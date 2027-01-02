"""Read the private BIBLE-08 archive locally; retain only references and diagnostics."""
from pathlib import Path
from zipfile import ZipFile
from io import BytesIO, StringIO
from xml.etree import ElementTree as ET
from hashlib import sha256
from collections import Counter
import csv, json, sys, re

out = Path(__file__).parent
def save(name, value):
    (out / name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')

archive = ZipFile(sys.argv[1])
def read(name):
    return json.loads(archive.read(name))

manifest = read('manifest.json')
audit = list(csv.DictReader(StringIO(archive.read('audit.csv').decode('utf-8-sig'))))
docs = {}
for path in archive.namelist():
    if not path.endswith('.docx'):
        continue
    xml = ET.fromstring(ZipFile(BytesIO(archive.read(path))).read('word/document.xml'))
    rows = [[''.join(t.text or '' for t in cell.findall('.//{*}t')).strip()
             for cell in row.findall('./{*}tc')] for row in xml.findall('.//{*}tr')]
    docs[len(rows)] = rows
assert sorted(docs) == [0,8,92,364,365,729,1093]
plans = []
for index in [2,1,0,4,3,5]:
    info = manifest['plans'][index]
    name = info['id']
    raw, stage = [read(f'{folder}/{name}.json') for folder in ('raw','staging')]
    assert stage['id'] == name
    diagnostics = [r for r in audit if r['planId']==name]
    assert Counter(r['severity'] for r in diagnostics) == info['diagnostics']
    plan = {key:stage[key] for key in ('id','title','description','revision')}
    plan['positions'] = []
    plan['docDifferences'] = []
    if 'groups' in stage:
        groups = zip(raw['groups'],stage['groups'],strict=True)
        for group, draft in groups:
            assert group['group'] == draft['group']
            for row, item in zip(group['sequence'],draft['sequence'],strict=True):
                assert row['position']==item['position'] and row['display']==item['legacyDisplay']
                plan['positions'].append(dict(id=f"g{group['group']}-p{row['position']:04}",readings=item['readingCandidates']))
    else:
        count = info['legacyRows']
        word = [row for row in docs[{727:729,1092:1093}.get(count,count)] if row[0].isdigit()]
        if count==727 and word[-1][0]=='728' and not any(word[-1][1:]):
            word.pop()
        plan['wordRows']=len(word)
        if count==1092:
            assert word[144][1]==word[145][1]=='ДЕЯНИЯ 13,1_12'
            plan['wordOnly'] = word.pop(145)
        assert len(word)==count
        for n,(row,item) in enumerate(zip(raw['days'],stage['days'],strict=True),1):
            assert row['day']==item['day']==n and row['legacyId']==item['legacyId']
            assert row['display']==item['legacyDisplay'] and row['rest']==item['rest']
            pos=dict(id=item['id'],readings=item['readingCandidates'])
            if item['rest']: pos['rest']=True
            plan['positions'].append(pos)
            cells=word[n-1] if n<=len(word) else ['']
            def numbers(s): return re.findall(r'\d+',s)
            if not item['rest'] and numbers(' '.join(cells[1:]))!=numbers(row['display']):
                plan['docDifferences'].append([n,cells[0],numbers(' '.join(cells[1:])),numbers(row['display'])])
    assert len(plan['positions'])==info['legacyRows']
    assert sum(len(p['readings']) for p in plan['positions'])==info['candidateReferences']
    assert sum(bool(p.get('rest')) for p in plan['positions'])==info.get('restDays',0)
    plan['flags']=[[r['day'],r['code']] for r in diagnostics]
    plans.append(plan)
candidate=read('candidate/legacy-nt-chronological-92.json')
nt=plans[0]
assert [day['id'] for day in candidate['days']]==[day['id'] for day in nt['positions']]
assert [i for i,(p,c) in enumerate(zip(nt['positions'],candidate['days']),1) if p!=c]==[59]
reading=nt['positions'][58]['readings'][1]
assert reading == dict(book='acts',chapter=19,firstVerse=1,lastVerse=41)
reading['lastVerse']=40
assert nt['positions']==candidate['days']
nt['positions']=candidate['days']
save('sources.json',dict(corpusSha256=manifest['corpusSha256'],archive=sha256(Path(sys.argv[1]).read_bytes()).hexdigest(),
     ntCoverage={v:c['expectedDistinctVerses'] for v,c in read('candidate/nt-technical-coverage.json')['coverage'].items()},plans=plans))
