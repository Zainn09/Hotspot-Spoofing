import re, pathlib, sys, unicodedata

root = pathlib.Path(".").resolve()

# Generated and third-party trees are not project documentation. Scanning them
# reports their broken relative links as ours.
SKIP_DIRS = {
    ".git",
    "node_modules",
    "dist",
    "build",
    "coverage",
    ".gradle",
}

md_files = sorted(
    p for p in root.rglob("*.md") if not (SKIP_DIRS & set(p.relative_to(root).parts))
)

def slug(text):
    text = text.strip().lower()
    text = re.sub(r"`|\*|_", "", text)
    out = []
    for ch in text:
        if ch.isalnum() or ch in " -":
            out.append(ch)
    s = "".join(out).replace(" ", "-")
    return s

anchors = {}
for f in md_files:
    a = set()
    for line in f.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^(#{1,6})\s+(.*)$", line)
        if m:
            a.add(slug(m.group(2)))
    anchors[f] = a

link_re = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
bad = []
total = 0
for f in md_files:
    for m in link_re.finditer(f.read_text(encoding="utf-8")):
        target = m.group(2)
        if target.startswith(("http://", "https://", "mailto:")):
            continue
        total += 1
        path_part, _, frag = target.partition("#")
        dest = (f.parent / path_part).resolve() if path_part else f.resolve()
        if not dest.exists():
            bad.append(f"{f.relative_to(root)}: MISSING FILE -> {target}")
            continue
        if frag:
            if dest in anchors and slug(frag) not in anchors[dest] and frag not in anchors[dest]:
                bad.append(f"{f.relative_to(root)}: MISSING ANCHOR -> {target}")

print(f"markdown files scanned : {len(md_files)}")
print(f"internal links checked : {total}")
print(f"problems               : {len(bad)}")
for b in bad:
    print("  " + b)
sys.exit(1 if bad else 0)
