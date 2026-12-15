"""Build a page-level index for the Siete maintenance portal."""
import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlencode, urljoin, urlsplit
from bs4 import BeautifulSoup
from pypdf import PdfReader

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "search-index"
BASE = "https://malamal32.github.io/SieteMaintenanceV2/"
PREFIX = "/SieteMaintenanceV2/"
SKIP = {".git", ".github", "search-index", "node_modules", "assets"}
def relative(path):
    return path.relative_to(ROOT).as_posix()
def local_path(href, source):
    try:
        url = urlsplit(urljoin(BASE + quote(source, safe="/"), href))
        if url.netloc.lower() != "malamal32.github.io" or not url.path.startswith(PREFIX):
            return None
        return unquote(url.path[len(PREFIX):])
    except ValueError:
        return None
def tidy(value):
    return re.sub(r"\s+", " ", value or "").strip()
def name(value):
    return Path(value).stem.replace("-", " ").replace("_", " ").title()
def meta(path):
    parts = path.split("/")
    department = next((p.title() for p in parts if p in ("chips", "tortillas")), "")
    machine = ""
    if department:
        i = next(i for i,p in enumerate(parts) if p in ("chips","tortillas"))
        if len(parts)>i+1:
            machine = name(parts[i+1])
    return department, machine
def write(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",",":")), encoding="utf-8")
def viewer(pdf, parent):
    params = {"file": BASE+quote(pdf,safe="/"), "return": BASE+quote(parent,safe="/")}
    return "pdf-viewer.html?"+urlencode(params)

def main():
    OUT.mkdir(exist_ok=True)
    files = [p for p in ROOT.rglob("*") if p.is_file() and not (set(p.relative_to(ROOT).parts)&SKIP)]
    htmls = sorted(p for p in files if p.suffix.lower()==".html" and p.relative_to(ROOT).parts[0] in ("machines","manuals","sops"))
    pdfs = sorted(p for p in files if p.suffix.lower()==".pdf")
    pdf_set = {relative(p) for p in pdfs}
    links = defaultdict(list)
    entries = []
    issues = []
    for p in htmls:
        rel=relative(p)
        department,machine=meta(rel)
        soup=BeautifulSoup(p.read_text(encoding="utf-8",errors="replace"),"html.parser")
        title=tidy((soup.find("h1") or soup.title or soup).get_text(" ",strip=True)) or name(rel)
        for a in soup.find_all("a", href=True):
            href=a["href"]
            target=local_path(href,rel)
            if target=="pdf-viewer.html":
                params=parse_qs(urlsplit(href).query)
                target=local_path(params.get("file",[""])[0],rel)
            if target not in pdf_set:
                continue
            heading=a.find(["h3","h4","strong"])
            label=tidy((heading or a).get_text(" ",strip=True)) or name(target)
            links[target].append((rel,label))
        for node in soup.select("script,style,nav,footer,header,.back-link,.open-label,.pending-note"):
            node.decompose()
        body=tidy((soup.find("main") or soup.body or soup).get_text(" ",strip=True))
        typ={"machines":"Machine","manuals":"Manual","sops":"SOP"}[rel.split("/")[0]]
        # Empty SOP placeholders are not searchable procedures.
        if typ=="SOP" and re.search(r"(coming soon|no sop|not yet available|pending upload)",body,re.I) and len(body)<450:
            continue
        entries.append(dict(title=title,department=department,machine=machine,type=typ,href=quote(rel,safe="/"),text=body))
    # Stable per-PDF page records; reuse extracted text when bytes haven't changed.
    old={}
    try:
        prior=json.loads((OUT/"manifest.json").read_text(encoding="utf-8"))
        for shard in prior.get("shards",[]):
            for rec in json.loads((OUT/shard["file"]).read_text(encoding="utf-8")):
                if rec.get("source") and rec.get("hash"):
                    old.setdefault((rec["source"],rec["hash"]),[]).append(rec)
    except (OSError,ValueError,KeyError,TypeError):
        pass
    textless=0
    for p in pdfs:
        rel=relative(p)
        department,machine=meta(rel)
        candidates=links.get(rel,[])
        parent,title=candidates[0] if candidates else ("index.html",name(rel))
        if not candidates:
            parts=rel.split("/")
            if len(parts)>=3 and parts[0] in ("manuals","sops"):
                guess="/".join(parts[:3])+".html"
                if (ROOT/guess).exists():parent=guess
        kind="Drawing" if re.search(r"drawings?|schematics?|prints?|wiring",title+" "+rel,re.I) else "Parts" if re.search(r"parts|spare|catalog",title+" "+rel,re.I) else "SOP" if rel.startswith("sops/") else "Manual"
        base=dict(title=title,department=department,machine=machine,type=kind,href=viewer(rel,parent),source=rel)
        try:
            with p.open("rb") as handle:
                digest=hashlib.file_digest(handle,"sha256").hexdigest()
            cached=old.get((rel,digest))
            if cached:
                pages=[(r.get("page"),r.get("text","")) for r in cached if r.get("page")]
                if not pages:pages=[(None,"")]
            else:
                reader=PdfReader(p,strict=False)
                pages=[]
                for i,page in enumerate(reader.pages,1):
                    try:
                        text=tidy(page.extract_text() or "")
                    except Exception as exc:
                        issues.append({"file":rel,"page":i,"error":type(exc).__name__})
                        text=""
                    pages.append((i,text))
                if not pages:pages=[(None,"")]
            for page,text in pages:
                if page and not text:textless+=1
                entries.append(dict(base,hash=digest,page=page,text=text))
        except Exception as exc:
            issues.append({"file":rel,"error":type(exc).__name__})
            entries.append(dict(base,text=""))
    groups=defaultdict(list)
    for rec in entries:
        groups[(rec["department"],rec["machine"])].append(rec)
    shards=[]
    active=set()
    for group,records in sorted(groups.items()):
        # Keep each JSON response manageable; avoid downloading any PDF at query time.
        chunk=[];size=0;part=0
        def flush():
            nonlocal chunk,size,part
            if not chunk:return
            part+=1
            key=hashlib.sha256(("|".join(group)).encode()).hexdigest()[:14]
            filename=f"{key}-{part}.json"
            write(OUT/filename,chunk);active.add(filename)
            shards.append({"file":filename,"department":group[0],"machine":group[1],"records":len(chunk)})
            chunk=[];size=0
        for rec in records:
            n=len(json.dumps(rec,ensure_ascii=False).encode("utf-8"))
            if size+n>2_000_000:flush()
            chunk.append(rec);size+=n
        flush()
    for p in OUT.glob("*.json"):
        if re.fullmatch(r"[a-f0-9]{14}-\d+\.json",p.name) and p.name not in active:p.unlink()
    write(OUT/"manifest.json",{"version":1,"shards":shards,"documents":len(pdfs),"pages":sum(bool(r.get("page")) for r in entries),"textlessPages":textless,"htmlPages":len(htmls),"issues":len(issues)})
    write(OUT/"report.json",{"issues":issues,"textlessPages":textless})
    print(f"Indexed {len(pdfs)} PDFs and {len(htmls)} HTML pages; {textless} pages have no text; {len(issues)} extraction issues.")
if __name__=="__main__":
    main()
