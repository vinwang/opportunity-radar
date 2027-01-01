import { createHash } from "node:crypto";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import type { Capture } from "./collect.ts";
import type { Tx } from "./store.ts";
import { Problem,validLink } from "./schema.ts";
import { isTopicNotice } from "./web-sources.ts";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export function contextTitleKey(title:string) {
  const normalized=title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
  return normalized.length>=12||[...normalized].filter(c=>/\p{Script=Han}/u.test(c)).length>=6?hash(normalized):null;
}

// Deliberately not savePage(): an authorized background feed mirroring an
// already reviewed discussion must never set supply_locked on that evidence.
// Context records retain source-specific provenance, not buyers or authors.
export async function saveMarketPage(tx:Tx,sourceId:number,items:Capture[],historical:boolean,now=new Date()) {
  const [source]=await tx`select market_context,supply_only,approved_at,kind,archived from radar.sources where id=${sourceId} for share`;
  if(!source||!source.marketContext||!source.supplyOnly||!source.approvedAt||source.archived||!["rss","json"].includes(source.kind))
    throw new Problem("该来源当前未获准作为市场背景，已停止入库",409);
  if(items.length>250)throw new Problem("背景窗口超出原适配器上限");
  let added=0,changed=0;
  for(const raw of items){
    if(!raw.externalId||raw.externalId.length>400)throw new Problem("背景条目标识无效");
    const [prev]=await tx`select id,canonical_key,title,excerpt,url,published_at,withdrawn from radar.market_context_items
      where source_id=${sourceId} and external_id=${raw.externalId} for update`;
    if(raw.withdrawn||isTopicNotice(raw)){
      if(prev&&!prev.withdrawn){
        await tx`update radar.market_context_items set withdrawn=true,title='',excerpt='',url='',title_key=null,seen_at=${now} where id=${prev.id}`;
        changed++;
      }
      continue;
    }
    if(!validLink(raw.url))throw new Problem("背景原文链接无效");
    const key=identityKeyForUrl(raw.url,{keepFragment:true});
    if(!key)throw new Problem("无法确定背景原文地址");
    const canonical=hash(key);
    if(prev?.canonicalKey!==undefined&&prev.canonicalKey!==canonical)
      throw new Problem("背景来源同一标识指向不同原文，已拒绝覆盖");
    if(raw.detach){
      if(prev&&!prev.withdrawn){
        await tx`update radar.market_context_items set withdrawn=true,title='',excerpt='',url='',title_key=null,seen_at=${now} where id=${prev.id}`;
        changed++;
      }
      continue;
    }
    const title=raw.title.trim().slice(0,220), excerpt=raw.text.trim().slice(0,500),titleKey=contextTitleKey(title);
    if(!title)continue;
    const pub=raw.publishedAt&&Number.isFinite(Date.parse(raw.publishedAt))?new Date(raw.publishedAt):null;
    if(!prev){
      await tx`insert into radar.market_context_items(source_id,external_id,canonical_key,title_key,title,excerpt,url,published_at,discovered_at,seen_at,historical)
        values(${sourceId},${raw.externalId},${canonical},${titleKey},${title},${excerpt},${raw.url},${pub},${now},${now},
          ${historical||!pub||pub.getTime()>now.getTime()||pub.getTime()<now.getTime()-48*3600000})`;
      added++;
    }else{
      if(prev.withdrawn||prev.title!==title||prev.excerpt!==excerpt||prev.url!==raw.url||prev.publishedAt?.toISOString()!==pub?.toISOString())changed++;
      await tx`update radar.market_context_items set title=${title},title_key=${titleKey},excerpt=${excerpt},url=${raw.url},
        published_at=${pub},seen_at=${now},withdrawn=false where id=${prev.id}`;
    }
  }
  return {added,changed,revised:[] as number[]};
}
