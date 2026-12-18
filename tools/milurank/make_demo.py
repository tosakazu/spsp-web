import re
import sys
from pathlib import Path

dist = Path(sys.argv[1])
out = Path(sys.argv[2])
site_root = "https://spsp.games/jp/"

page = (dist / "milurank" / "index.html").read_text(encoding="utf-8")


def read(rel):
    return (dist / "milurank" / rel).resolve().read_text(encoding="utf-8")


def js_safe(s):
    return s.replace("</script", "<\\/script").replace("<!--", "<\\!--")


def inline_css(m):
    return "<style>\n" + read(m.group(1)) + "\n</style>"


def inline_js(m):
    src = read(m.group(1))
    if m.group(1).endswith("assets/milurank.js"):
        flag = 'var DEMO = params.get("demo") === "1";'
        assert src.count(flag) == 1, "demo flag not found"
        src = src.replace(flag, "var DEMO = true;")
        guard = "(function () { var rs = history.replaceState.bind(history); history.replaceState = function () { try { rs.apply(null, arguments); } catch (e) {} }; })();\n"
        src = guard + src
    return "<script>\n" + js_safe(src) + "\n</script>"


boot = '<script src="../js/lang_boot.js"></script>'
assert boot in page
page = page.replace(boot, boot + '<script src="../i18n/en.js"></script>', 1)
page = re.sub(r'<link rel="stylesheet" href="([^"]+)">', inline_css, page)
page = re.sub(r'<script src="([^"]+)"></script>', inline_js, page)
page = re.sub(r'<link rel="canonical"[^>]*>', "", page)
page = page.replace(
    "</head>",
    '<style id="__spsp_logo_css">\n' + (dist / "logo.css").read_text(encoding="utf-8") + "\n</style></head>",
    1,
)
page = page.replace('data-root="../" data-lang-root="../"', f'data-root="{site_root}" data-lang-root="{site_root}"', 1)

assert 'src="../' not in page and 'href="../' not in page, "unresolved relative asset"
out.write_text(page, encoding="utf-8")
print(out, len(page.encode("utf-8")))
