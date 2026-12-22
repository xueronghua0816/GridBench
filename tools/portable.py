"""Pinned application-local Python distributions. No pip, environment cloning or runtime downloads."""
from hashlib import sha256
import json
from pathlib import Path
import shutil
import urllib.request
from urllib.parse import unquote, urlsplit
import zipfile

ROOT=Path(__file__).resolve().parents[1]
WH=ROOT/'build/portable/packages'
LOCK=Path(__file__).with_name('runtime-lock.json')
SPEC=json.loads(LOCK.read_bytes())
CPU=SPEC['torch']['cpu']
ALL=[SPEC['python'], *SPEC['shared'], CPU]
GPU_NAMES={'cu128':'GridBench-CUDA128.gbr','cu130':'GridBench-CUDA130.gbr'}
GPU_LABELS={'cu128':'CUDA 12.8','cu130':'CUDA 13.0'}
# Bump layout after changing isolation, installation or import paths.
CACHE_ID=sha256(b'GridBench-portable-4\n'+json.dumps(SPEC,sort_keys=True).encode()).hexdigest()[:16]

def filehash(path):
    h=sha256()
    with Path(path).open('rb') as stream:
        for b in iter(lambda:stream.read(2**20),b''):h.update(b)
    return h.hexdigest()

def location(item):
    return WH/unquote(urlsplit(item['url']).path.split('/')[-1])

def fetch(item,offline):
    p=location(item)
    if not p.is_file():
        if offline:raise FileNotFoundError(f'Missing build archive {p.name}')
        WH.mkdir(parents=True,exist_ok=True)
        temp=p.with_suffix('.download')
        print('Downloading',p.name,flush=True)
        try:
            with urllib.request.urlopen(item['url'],timeout=150) as src,temp.open('wb') as dst:
                shutil.copyfileobj(src,dst,length=1024*1024)
            check(temp,item)
            temp.replace(p)
        finally:temp.unlink(missing_ok=True)
    else:check(p,item)
    return p

def check(path,item):
    if path.stat().st_size!=item['size'] or filehash(path)!=item['sha256']:
        raise ValueError(f'Unexpected length or SHA-256 for {path.name}')
    if not zipfile.is_zipfile(path):raise ValueError(f'Invalid package {path.name}')

def prepare(offline):
    for item in ALL:fetch(item,offline)

def embedded():
    return [('GridBench.Wheel.'+item['name'],location(item)) for item in ALL[1:]]

def descriptor():
    def meta(item,mode=''):
        return {'name':item['name'],'version':item['version'],'size':item['size'],
                'sha':item['sha256'],'mode':mode,'file':GPU_NAMES.get(mode,'')}
    return {'key':CACHE_ID,'shared':[meta(item) for item in SPEC['shared']],
            'flavors':[meta(item,k) for k,item in SPEC['torch'].items()]}

def description():
    return dict(python=SPEC['python']['version'],torch=CPU['version'].split('+')[0],
                numpy=next(x['version'] for x in SPEC['shared'] if x['name']=='numpy'))

def notices(items):
    sections=[]
    seen=set()
    for item in items:
        sections.append(item['name']+' '+item['version']+'\n'+item['url']+'\nSHA-256 '+item['sha256'])
        with zipfile.ZipFile(location(item)) as z:
            for n in z.namelist():
                name=n.lower()
                if n.endswith('/') or '.dist-info/' not in name:continue
                if not ('/licenses/' in name or Path(name).name.startswith(('license','notice','copying'))):continue
                blob=z.read(n)
                digest=sha256(blob).digest()
                if digest in seen:continue
                seen.add(digest)
                sections.append(n+'\n'+blob.decode('utf-8-sig','replace'))
    return '\n\n'.join(sections)

