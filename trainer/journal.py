"""Per-training-job state. All checkpoint paths are internal, never supplied by a scenario."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import numpy as np

def sha(data):
    return hashlib.sha256(data).hexdigest()

def read(path):
    return Path(path).read_bytes()

def file_sha(path):
    return sha(read(path))

def json_bytes(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode('utf8')

def npz(**arrays):
    out = io.BytesIO()
    np.savez_compressed(out, **arrays)
    return out.getvalue()

def unpack(blob):
    with np.load(io.BytesIO(blob),allow_pickle=False) as z:
        return dict(z.items())

def dump_torch(value):
    import torch
    out=io.BytesIO()
    torch.save(value,out)
    return out.getvalue()

def load_torch(blob):
    import torch
    return torch.load(io.BytesIO(blob),map_location='cpu',weights_only=True)

def commit(path, raw):
    path=Path(path)
    temp=path.with_name(path.name+'.partial')
    with temp.open('wb') as handle:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp,path)

class Store:
    def __init__(self,folder):
        self.folder=Path(folder)
        self.folder.mkdir(parents=True,exist_ok=True)

    def path(self,key):
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,116}',key):
            raise ValueError('Unexpected checkpoint key')
        return self.folder / (key+'.gbc')

    def get(self,key):
        p=self.path(key)
        if not p.exists():return None
        data=p.read_bytes()
        if len(data)<65 or data[:64]!=sha(data[64:]).encode('ascii'):
            raise ValueError('检查点校验失败，请选择从头训练。')
        return data[64:]

    def put(self,key,data):
        commit(self.path(key),sha(data).encode('ascii')+data)

    def obj(self,key,value=None):
        if value is not None:
            self.put(key,json_bytes(value))
            return value
        raw=self.get(key)
        return json.loads(raw) if raw is not None else None

class SeedBook:
    def __init__(self,store,seed):
        self.store=store
        self.prefix='b'+str(seed)+'_'

    def get(self,key):
        return self.store.get(self.prefix+key)

    def put(self,key,data):
        # Only the resumable state is required. No history of duplicate full weights.
        if key=='last':self.store.put(self.prefix+key,data)

