"""Turn the official RFC Index XML into searchable bibliographic metadata.
Usage: python3 apps/live/scripts/index-rfc.py /path/to/rfc-index.xml YYYY-MM-DD
The XML can be obtained from https://www.rfc-editor.org/rfc-index.xml .
No article text, abstracts, authors or e-mail addresses are stored.
"""
from pathlib import Path
from xml.etree import ElementTree as ET
from datetime import date
import hashlib, sys, json
source=Path(sys.argv[1]).read_bytes()
asof=date.fromisoformat(sys.argv[2])
if len(source)>32_000_000 or b'<!DOCTYPE' in source:raise ValueError("Unexpected XML")
entries=[]
for row in ET.fromstring(source).findall('{*}rfc-entry'):
    num=int(row.findtext('{*}doc-id')[3:])
    title=' '.join(''.join(row.find('{*}title').itertext()).split())
    year=row.findtext('{*}date/{*}year')
    if not title or not year or int(year)>asof.year or 'not issued' in title.lower():continue
    entries.append([num,title,int(year)])
assert len(entries)>9000 and len({r[0] for r in entries})==len(entries)
data=dict(asOf=asof.isoformat(),source='https://www.rfc-editor.org/rfc-index.xml',
          xmlSha256=hashlib.sha256(source).hexdigest(),items=entries)
target=Path(__file__).resolve().parents[1]/'data/rfc-index.json'
target.write_text(json.dumps(data,ensure_ascii=False,separators=(',',':'))+'\n')
print('RFC bibliographic records',len(entries),'as of',asof)
