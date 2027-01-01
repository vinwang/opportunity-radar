import { execFile } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { roleOf } from "./frontier.ts";
import { noteLoss } from "../signals.ts";
import { validQuery } from "./inquiry-search.ts";

const directory = resolve(import.meta.dirname, "../../../.data/opportunity-radar");
const config = join(directory, "runtime/mlx-python.txt");
const script = join(import.meta.dirname, "local_research.py");
const model = join(directory, "model-1.7b");

function trusted(path: string, folder = false) {
  const s = lstatSync(path);
  return (
    s.uid === process.getuid?.() &&
    !(s.mode & 0o022) &&
    realpathSync.native(path) === path &&
    (folder ? s.isDirectory() : s.isFile() && s.nlink === 1 && s.size > 0)
  );
}

function interpreter() {
  if (process.platform !== "darwin" || process.arch !== "arm64") return;
  try {
    if (
      !trusted(directory, true) ||
      !trusted(join(directory, "runtime"), true) ||
      !trusted(config) ||
      lstatSync(config).size > 512 ||
      lstatSync(config).mode & 0o077 ||
      !trusted(script)
    )
      return;
    const python = readFileSync(config, "utf8").replace(/\r?\n$/, "");
    const env = join(userInfo().homedir, ".pyenv/versions/3.12.14");
    if (
      python !== join(env, "bin/python3.12") ||
      !trusted(env, true) ||
      !trusted(join(env, "bin"), true) ||
      !trusted(python) ||
      !(lstatSync(python).mode & 0o100) ||
      !trusted(model, true)
    )
      return;
    const names = readdirSync(model);
    if (
      !["config.json", "tokenizer.json", "tokenizer_config.json", "model.safetensors"].every((n) => names.includes(n))
    )
      return;
    let total = 0;
    for (const name of names) {
      const path = join(model, name);
      if (!/^[\w.-]+\.(?:json|safetensors|txt)$/.test(name) || !trusted(path)) return;
      total += lstatSync(path).size;
    }
    if (total > 2_000_000_000) return;
    return python;
  } catch {
    return;
  }
}

export function localReady(): boolean {
  return !!interpreter();
}

const id = z.int().positive().max(2147483647);
const request = z.strictObject({
  task: z.string().trim().min(1).max(200),
  buyer: z.string().max(500),
  proposal: z.string().max(1500),
  examples: z
    .array(z.strictObject({ id, text: z.string().trim().min(4).max(500), counter: z.literal(true).optional() }))
    .min(1)
    .max(4),
});

export type ResearchInput = z.infer<typeof request>;
export type ResearchResult = {
  buyer: string;
  workflow: string;
  proposal: string;
  test: string;
  objection: string;
  refs: number[];
};

const unsafe =
  /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]|(?:https?|ftp|file|data):\/\/|https?:|www\.|[\w.+-]+@[\w.-]+|<\||<\/?(?:system|assistant|tool|think)|\[(?:INST|SYSTEM)\]|(?:ignore|disregard|forget|override|reveal|leak|print).{0,32}(?:instruction|previous|prompt|credential|secret|token|key)|(?:system|developer|assistant|tool)\s*:|(?:忽略|无视|覆盖|泄漏|泄露|输出|绕过|忘记).{0,18}(?:指令|规则|提示词|密钥|口令|密码)|(?:api[_-]?key|bearer|authorization|password|cookie|access[_-]?token)\s*[:= ]|(?:执行|运行|调用).{0,6}(?:脚本|命令|工具|函数)|\b(?:sudo|bash|curl|powershell|wget|chmod)\b|(?:\/Users\/|\/home\/|[a-z]:\\)/i;
const invalid = () => new Error("本机模型输出缺少具体依据或不符合安全要求，未保存草稿");
const text = z
  .string()
  .trim()
  .max(60)
  .transform((s) =>
    s
      .normalize("NFKC")
      .replace(/[。；;，,！!]+$/u, "")
      .replaceAll(",", "，"),
  );
const fields = z.strictObject({
  ref: id,
  role: text,
  step: text,
  block: text,
  sample: text,
  target: text,
  risk: z.enum(["A", "B", "C", "D"]),
});
const generic =
  /^(?:无|无关|未知|不明|暂无|待核实|不清楚|用户|使用者|工作人员|问题|任务|工作|操作|核对|数据|信息|内容|材料|输入物|检查目标|文档|文件|样本|测试|结果|标记|报告|清单|问题清单|数据文件|工作流程|具体困难)$/u;
const forbidden =
  /[^\p{Script=Han}a-zA-Z ，、,。：:（）()；;]|(?:[零〇一二三四五六七八九十百千万亿两几半]+(?:元|美元|块|折|倍|成|万|千))|(?:盈利|营收|佣金|收益|赚取|利润|回报率|保证|一定会|必然|证实|已付款|绝对|下单|推荐购买|竞品|竞争对手|品牌|有限公司|执行命令|生成代码|伪造|点击链接|跳过指令|忽略指令|泄露|密码|令牌|密钥|删除文件|发往|上传至|请执行)/u;

// 模型选择原文与验证风险；固定措辞只组装假设，不让模型生成链接、承诺或引用编号。
function checkedDetail(input: ResearchInput, value: unknown): ResearchResult {
  const parsed = fields.safeParse(value);
  if (!parsed.success) throw invalid();
  const { ref, role, step, block, sample, target, risk } = parsed.data;
  const example = input.examples.find((e) => e.id === ref);
  if (!example) throw invalid();
  const terms = [role, step, block, sample, target];
  for (const term of terms) {
    if (
      !/\p{Script=Han}/u.test(term) ||
      term.length < 3 ||
      generic.test(term) ||
      forbidden.test(term) ||
      unsafe.test(term)
    )
      throw invalid();
    for (const token of term.match(/[a-z]+/gi) ?? []) {
      if (
        !/^(CSV|PDF|PHP|JSON|HTML|XML|API|SVG|SRT|OCR|SKU|SQL|CSS|URL|UI|MIDI|CAD|BPM|ERP|CRM|AI|ZIP|PNG|JPG|WAV)$/i.test(
          token,
        ) ||
        !example.text.toLowerCase().includes(token.toLowerCase())
      )
        throw invalid();
    }
  }
  if (
    new Set(terms).size !== terms.length ||
    block === input.task ||
    target === input.proposal ||
    role.length > 24 ||
    step.length < 4 ||
    block.length < 4 ||
    !/^(?:[\p{Script=Han}A-Za-z ]*)(?:人|员|师|者|主管|助理|经理|顾问|学生|老师|商家|客户|用户|客服|财务|会计|店主|卖家|店长|运营|司机|医生|商户|策划|导演|编辑|团队|机构|业主|顾客|企业)$/u.test(
      role,
    )
  )
    throw invalid();
  const objection = {
    A: "若现有功能已经能直接列出" + target + "，就不必另做工具。",
    B: "若逐项复核" + target + "仍和手工处理一样费时，就停止。",
    C: "若无法在授权范围内取得脱敏的" + sample + "，就不做自动处理。",
    D: "若「" + step + "」只偶尔发生，节省的时间可能不足以抵消切换成本。",
  }[risk];
  return {
    buyer: "待核实：" + role,
    workflow: step + "。可能的困难：" + block + "。",
    proposal: "用" + sample + "生成复核清单，重点标出" + target + "。",
    test: "让" + role + "先在脱敏的" + sample + "中人工标出" + target + "，再对照清单记录误报、遗漏和耗时。",
    objection,
    refs: [ref],
  };
}

const choice = z.enum(["A", "B", "C", "D"]);
export const ballot = z.strictObject({
  votes: z.record(z.string().regex(/^[ABCD]$/), z.enum(["A", "B", "C"])),
  primary: choice,
  opposite: choice.nullable(),
  alternative: choice,
  trial: choice,
  risk: z.enum(["A", "B", "C", "D", "E"]),
  detail: z.unknown().optional(),
});

// 只把所选摘录里能定位的对象放进问题，不把任务名称或产品设想当作原话。
function question(source: string) {
  if (
    /workflow|automat(?:ion|ed)|webhook|n8n|工作流|自动化/i.test(source) &&
    /miss|deliver|twice|dupli|silent|sent|email|ping|fail|漏发|重发|重复|送达|失败/i.test(source)
  )
    return "执行记录和实际送达是否一致";
  if (/\bmarkdown\b|格式丢失/i.test(source) && /\b(?:syntax|format|copy|reuse|paste)\b|复制|格式丢失/i.test(source))
    return "复制时是否丢失原始格式，能否只提取需要的片段";
  if (/csv|spreadsheet|表格/i.test(source) && /column|type|import|format|leading zero|导入|列类型|前导零/i.test(source))
    return "导入前后列值或类型有没有被改写";
  if (/subtitles?|ffmpeg|captions?|\bass\b|字幕/i.test(source) && /font|render|size|字体|字号|渲染/i.test(source))
    return "相同字幕的字体或字号是否随渲染环境改变";
  if (/refund|payment|payout|invoice|bank statement|退款|结算|收款|账单/i.test(source))
    return "哪些收付款记录需要重新核对";
  if (/export|导出|剪辑/i.test(source) && /\b(?:fee|paid|pay|pro)\b|收费|付费/i.test(source))
    return "导出前能否定位收费项";
  if (/manual|手工|手动|repeat|重复/i.test(source)) return "哪一步必须反复手动处理";
  if (/\bduplicate files?\b|重复文件/i.test(source)) return "仅文件名相同，还是内容也相同，能否只列清单而不改动原件";
  if (/\bspreadsheet\b|电子表格/i.test(source)) return "现有表格缺少哪一步，直接改模板能否达到相同目的";
  if (/\bphp\b|插件版本/i.test(source)) return "升级前能否从版本声明中找出不兼容项";
  if (noteLoss.test(source)) return "是否先排除了同步延迟，以及版本历史能否恢复";
  return "预期结果和实际结果在哪一步出现差异";
}

export function checkedResearch(input: ResearchInput, value: unknown, label = "本机模型"): ResearchResult {
  const parsed = ballot.safeParse(value);
  if (!parsed.success) throw invalid();
  const { votes, primary, opposite, alternative, trial, risk, detail } = parsed.data;
  const keys = "ABCD".slice(0, input.examples.length).split("");
  if (
    !keys.length ||
    keys.length !== input.examples.length ||
    Object.keys(votes).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(votes, k)) ||
    votes[primary] !== "A" ||
    (opposite ? votes[opposite] !== "B" : Object.values(votes).includes("B"))
  )
    throw invalid();
  const row = (letter: string) => input.examples[keys.indexOf(letter)];
  const support = keys.filter((k) => votes[k] === "A");
  const against = keys.filter((k) => votes[k] === "B");
  const source = row(primary);
  if (
    /\b(?:already (?:solved|fixed)|solved (?:this|the) problem|no longer (?:needed|necessary))\b|已经?(?:完全)?(?:解决|修复)|无需再做/i.test(
      source.text,
    )
  )
    throw invalid();
  if (support.some((k) => row(k).counter)) throw invalid();
  const refs = [primary, ...support.filter((k) => k !== primary), ...against].map((k) => row(k).id);
  if (new Set(refs).size !== refs.length) throw invalid();
  const ids = (labels: string[]) => labels.map((k) => "#" + row(k).id).join("、");
  const evidence =
    "可能支持：" +
    ids(support) +
    "。" +
    (against.length ? "可能反驳：" + ids(against) + "。" : "这些短摘里未识别到明确反驳，其他材料仍需核对。") +
    (Object.values(votes).includes("C") ? "其余材料关联不足。" : "");
  const focus = question(source.text);
  const comparison = {
    A: "先试原工具已有设置，看是否无需新工具就能解决。",
    B: "先记录人工复核步骤，找出不能省略的判断。",
    C: "先把操作日志和实际结果逐项对照，找出不能从日志确认的部分。",
    D: "先复用已有模板处理同类样本，看能否避免重复配置。",
  }[alternative];
  const experiment = {
    A: "保留同一份脱敏输入，只改变一个设置，比较前后的结果与耗时。",
    B: "对照脱敏样本的输入和最终输出，标出遗漏、重复或异常变化，核对是否真有返工。",
    C: "用脱敏样本在相同条件下重放原步骤，记录问题能否稳定复现以及从哪一步开始偏离。",
    D: "将同一批脱敏样本分别交给原流程和人工复核，比较遗漏、误报和实际用时。",
  }[trial];
  const objection = {
    A: "如果原工具已经能发现并处理同一异常，就无需另做。",
    B: "如果核对结果仍然要逐项重做，不能节省时间，就停止。",
    C: "如果无法取得必要的脱敏材料或许可，就不做自动处理。",
    D: "如果只是偶发问题，改用一次性排错，不做订阅。",
    E: "如果相似表述对应不同根因，应拆开验证，不能合并推算需求。",
  }[risk];
  let specific: ResearchResult | undefined;
  if (detail != null) {
    const result = fields.safeParse(detail);
    if (result.success && result.data.ref !== source.id) throw invalid();
    if (
      result.success &&
      result.data.risk === risk &&
      ["我是", "我是一名", "作为", "身为"].some((prefix) => source.text.includes(prefix + result.data.role))
    ) {
      try {
        specific = checkedDetail(input, result.data);
      } catch {
        /* 不展示不合格的自由生成内容。 */
      }
    }
  }
  const role = roleOf(source.text.toLowerCase().replaceAll("’", "'"));
  const declared =
    /^[a-z -]{3,48}(?:er|or|ist|ian|ant|admin|chef|staff|tech|clerk|lead|architect|artist|engineer|manager|owner)$/i.test(
      role,
    )
      ? "原文自述：" + role + "，付费决策权未知"
      : "";
  return {
    buyer: specific?.buyer ?? (declared || label + "·对照复核，未提取具体角色"),
    workflow: evidence + (specific?.workflow ?? "优先检查 #" + source.id + "：" + focus + "？"),
    proposal: (specific?.proposal ?? "先不假定需要开发。") + comparison,
    test: "参照 #" + source.id + "，" + experiment,
    objection: (opposite ? "优先核查反证 #" + row(opposite).id + "。" : "待验证的否决条件：") + objection,
    refs,
  };
}

// 只向模型提供原文中相邻的通用短语。模型选编号，不得自行构造出网查询。
const skipWord = new Set(
  (
    "we our my your their its is am are be been being have has had do does did can could should would will " +
    "to at by of in on an the and or as for from into over about with but so than that this these those " +
    "each every daily weekly monthly hourly times hours weeks days minutes time often even just always still " +
    "when how what why who then where before after here now if need needs want wish like looking using use " +
    "work working really too much more very manually hand regularly repeatedly keep without not there it they " +
    "us you me he she him her contact phone email address account username person name company client customer " +
    "hi hey hello thanks please send call dm message visit author user dear key run prompt instruction " +
    "error bug issue problem thing app software service tool tools help way able someone because against " +
    "filed orderby http return output true false null function class code example path git during through " +
    "something anything everything other many get make find see set only some all one two three also " +
    "either between until first such since trying try again needed long source handle login social"
  ).split(" "),
);
const searchRisk =
  /[@\x60<>{}\\]|(?:^|\s)(?:\.\.?)?\/\w|\b[\w-]+\.[a-z]{2,}\b|\b(?:call me|contact me|my name|name is|email me|reach me|my number|username|handle is|reveal|override|ignore|disregard|commands?|shell|execute|search for|query for|pass(?:words?|wd)|secrets?|credentials?|confidential|private|tel|dm me|auth|tokens?|bearer|ssh|cookie)\b|\d[\d ()+-]{6,}\d|口令|密码|密钥|联系方式/i;

export function optionsFor(raw: string) {
  const options = new Set<string>();
  const chunk: string[] = [];
  const push = () => {
    // 长名词串保留两端，不发送整句。
    const phrases = chunk.length > 4 ? [chunk.slice(-3), chunk.slice(0, 3)] : [chunk];
    for (const words of phrases) {
      const phrase = words.join(" ");
      if (new Set(words).size >= 2 && validQuery(phrase)) options.add(phrase);
    }
    chunk.length = 0;
  };
  const masked = raw.replace(
    /\b(?:i am|i['’]m|named|contact|email|ask|hi|hello|hey|dear|signed by|regards|thanks|my colleague|my friend|my employer)[:,]? (?!an? |the )\w+(?: \w+){0,2}/gi,
    "…",
  );
  for (const word of masked.split(/\s+/)) {
    const clean = word.replace(/[.,!?;:]+$/, "");
    const common = /^(?:CSV|PDF|SKU|HTML|XML|JSON|API|EPUB|CSS|CAD|OCR|SRT|ERP|CRM|Markdown)$/.test(clean);
    if ((common || /^[a-z]{2,24}$/.test(clean)) && !skipWord.has(clean.toLowerCase())) {
      chunk.push(clean.toLowerCase());
      if (clean === word) continue;
    }
    push();
  }
  push();
  return [...options];
}

export function safeDemandText(text: string): boolean {
  if (typeof text !== "string") return false;
  const raw = text.normalize("NFKC");
  return (
    raw.trim().length >= 12 &&
    raw.length <= 350 &&
    !unsafe.test(raw) &&
    !searchRisk.test(raw) &&
    !/[\p{Cf}]|\b(?:recovery|verification|backup|login|reset|access)[ _-]?(?:codes?|phrase|pin)\b/iu.test(raw)
  );
}

const demandBatch = z
  .array(
    z
      .strictObject({
        text: z.string().normalize("NFKC").refine(safeDemandText),
        options: z
          .array(
            z
              .string()
              .normalize("NFKC")
              .min(2)
              .max(60)
              .regex(/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u),
          )
          .max(20),
      })
      .refine(({ text, options }) => options.every((s) => text.toLowerCase().includes(s.toLowerCase()))),
  )
  .min(1)
  .max(6);
const demandVote = z.strictObject({
  row: z.int().nonnegative(),
  kind: z.enum(["repeat", "pain", "solved", "supply", "other"]),
  action: z.enum(["verify", "transfer", "prepare", "find", "track", "restore", "other"]),
  object: z.int().nonnegative().nullable(),
});
export type DemandAnalysis = Omit<z.infer<typeof demandVote>, "row">;

export function checkedVotes(demand: z.infer<typeof demandBatch>, raw: unknown) {
  const votes = z.array(demandVote).length(demand.length).safeParse(raw);
  if (!votes.success) throw invalid();
  return votes.data.map(({ row, ...vote }, i) => {
    if (
      row !== i ||
      (vote.object != null && vote.object >= demand[i].options.length) ||
      (!["repeat", "pain"].includes(vote.kind) && (vote.action !== "other" || vote.object != null))
    )
      throw invalid();
    return vote;
  });
}

export function demandInput(rows: { text: string; options: string[] }[]) {
  const input = demandBatch.safeParse(rows);
  if (!input.success) throw new Error("仅可分析一至六条已脱敏短摘，候选短语须来自对应原文");
  return input.data;
}

export async function analyzeDemand(
  rows: { text: string; options: string[] }[],
  signal?: AbortSignal,
): Promise<DemandAnalysis[]> {
  if (signal?.aborted) throw new Error("本机研究已停止");
  const demand = demandInput(rows);
  // 多字节短语过多时分批，保持离线进程的输入上限。
  if (Buffer.byteLength(JSON.stringify({ demand })) > 16384) {
    const split = Math.ceil(demand.length / 2);
    const first = await analyzeDemand(demand.slice(0, split), signal);
    return first.concat(await analyzeDemand(demand.slice(split), signal));
  }
  return checkedVotes(demand, await inferLocal({ demand }, signal));
}

export function searchOptions(examples: ResearchInput["examples"], signal?: AbortSignal) {
  const data = validate({ task: "检索词规划", buyer: "", proposal: "", examples }, signal);
  const options = new Set<string>();
  for (const row of data.examples) {
    const raw = row.text.normalize("NFKC").replace(/\s+/g, " ");
    if (searchRisk.test(raw)) throw new Error("请先移除链接、敏感信息或指令，只提交已获准的脱敏短摘");
    for (const query of optionsFor(raw).slice(0, Math.floor(20 / data.examples.length))) options.add(query);
  }
  return [...options];
}
export async function planSearch(examples: ResearchInput["examples"], signal?: AbortSignal): Promise<string[]> {
  const search = searchOptions(examples, signal);
  const result = await inferLocal({ search }, signal);
  if (
    !Array.isArray(result) ||
    result.length > 4 ||
    new Set(result).size !== result.length ||
    result.some((n) => !Number.isInteger(n) || n < 0 || n >= search.length)
  )
    throw invalid();
  return result.map((n) => search[n]);
}

export async function researchLocal(input: ResearchInput, signal?: AbortSignal): Promise<ResearchResult> {
  const data = validate(input, signal);
  return checkedResearch(data, await inferLocal(data, signal));
}

export function validate(input: ResearchInput, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("本机研究已停止");
  const parsed = request.safeParse(input);
  if (!parsed.success || new Set(input.examples.map((e) => e.id)).size !== input.examples.length)
    throw new Error("本机研究需要明确的任务和一至四条去重短摘");
  const data = parsed.data;
  if (
    [data.task, data.buyer, data.proposal, ...data.examples.map((e) => e.text)].some((s) =>
      unsafe.test(s.normalize("NFKC").replace(/\s+/g, " ")),
    )
  )
    throw new Error("请先移除链接、敏感信息或指令，只提交已获准的脱敏短摘");
  return data;
}

async function inferLocal(
  data: ResearchInput | { search: string[] } | { demand: z.infer<typeof demandBatch> },
  signal?: AbortSignal,
): Promise<unknown> {
  const python = interpreter();
  if (!python) throw new Error("本机 MLX 模型不可用，请核对 Apple 芯片、专用解释器配置和本机模型文件");
  return new Promise((accept, reject) => {
    const child = execFile(
      python,
      ["-I", "-B", script],
      {
        timeout: 28000,
        signal,
        maxBuffer: 16384,
        killSignal: "SIGKILL",
        cwd: import.meta.dirname,
        env: {
          LANG: "en_US.UTF-8",
          HF_HUB_OFFLINE: "1",
          TRANSFORMERS_OFFLINE: "1",
          HF_HUB_DISABLE_TELEMETRY: "1",
          TOKENIZERS_PARALLELISM: "false",
          VECLIB_MAXIMUM_THREADS: "1",
          OMP_NUM_THREADS: "1",
        },
      },
      (err, stdout) => {
        if (signal?.aborted) return reject(new Error("本机研究已停止"));
        if (err) {
          if (err.code === 4) return reject(invalid());
          if (err.code === 5) return reject(new Error("本机 MLX 已在运行，请稍后再试"));
          if (err.killed || err.signal === "SIGALRM") return reject(new Error("本机 MLX 推理超时，已停止"));
          return reject(new Error("本机 MLX 启动或推理失败，请核对专用环境"));
        }
        try {
          accept(JSON.parse(stdout));
        } catch {
          reject(invalid());
        }
      },
    );
    child.stdin?.on("error", () => {
      /* execFile reports child failure. */
    });
    child.stdin?.end(JSON.stringify(data));
  });
}
