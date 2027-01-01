"""Extract a bounded static page already fetched through the radar's HTTPS guard."""
import json
import sys


def offline(event, _args):
    if event.startswith(("socket.", "subprocess.", "urllib.")) or event == "os.system":
        raise PermissionError("offline parser")


sys.addaudithook(offline)

try:
    from scrapling import Selector
except ImportError:
    sys.exit(3)


def extract(page, fields):
    root = Selector(content=page, adaptive=False, huge_tree=False)
    cards = root.css(fields["item"])
    if not cards or len(cards) > 250:
        sys.exit(4)
    rows = []
    for card in cards:
        def first(field):
            return card.css(fields[field]).first if fields.get(field) else None

        def text(node):
            if node is None:
                return ""
            return " ".join(node.get_all_text(separator=" ", strip=True, ignore_tags=("script", "style", "noscript", "template")).split())[:2048]

        def timestamp(node):
            if node is None:
                return ""
            return node.attrib.get("datetime") or node.attrib.get("content") or text(node)

        link = None if fields["url"] == "@page" else first("url")
        title = first("title")
        rows.append({
            "id": card.attrib.get("data-id") or card.attrib.get("id") or "",
            "url": link.attrib.get("href", "") if link is not None else "",
            "title": (title.attrib.get("title") or text(title)) if title is not None else "",
            "text": text(first("text")),
            "date": timestamp(first("date")),
            "updated": timestamp(first("updated")),
            "price": text(first("price")),
            "author": text(first("author")),
        })
    return rows


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--probe"]:
            sys.exit(0 if Selector(content="<p>ok</p>", adaptive=False).css("p") else 3)
        args = json.load(sys.stdin.buffer)
        result = extract(args["html"], args["fields"])
        sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
    except Exception:
        sys.exit(5)
