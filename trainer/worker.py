"""GridBench's isolated worker. A speed test does not grant permission to train."""
import os
import sys
import time
import hashlib
import json
import argparse
import secrets
import shutil
from pathlib import Path

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
os.environ['CUBLAS_WORKSPACE_CONFIG']=':4096:8'
for key in ('OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','OMP_NUM_THREADS','NUMEXPR_NUM_THREADS'):
    os.environ[key]='1'
sys.dont_write_bytecode=True

def checksum(blob):
    return hashlib.sha256(blob).hexdigest()

def program_id():
    h=hashlib.sha256()
    for p in sorted(HERE.rglob('*')):
        if p.is_file() and p.suffix in {'.py','.json','.npy'}:
            h.update(p.relative_to(HERE).as_posix().encode('utf8'))
            h.update(p.read_bytes())
    return h.hexdigest()

def event(obj):
    print('GB1 '+json.dumps(obj,ensure_ascii=False,allow_nan=False,separators=(',',':')),flush=True)

def approve(args,blob):
    if args.mode in ('train','resume'):
        if not args.confirm or args.confirm!=checksum(blob):
            raise ValueError('需要确认本次测速对应的完整配置。请返回界面重新测速。')
        if not args.quote or not args.quote.is_file():
            raise ValueError('缺少本机测速记录。')
        q=json.loads(args.quote.read_bytes())
        if q.get('job_id')!=args.confirm or not 0<=time.time()-q['measured_at']<=3600:
            raise ValueError('配置已变化或测速已超过一小时，请重新测速。')
        return q

def lookup(root):
    link=root/'active.txt'
    if not link.is_file():return None
    key=link.read_text(encoding='ascii').strip()
    if len(key)!=16 or not all(c in '0123456789abcdef' for c in key):return None
    return root/key

def process(args):
    blob=args.request.read_bytes()
    if len(blob)>6500000:raise ValueError('输入超过范围。')
    job=checksum(blob)
    quoted=approve(args,blob)
    if sys.version_info<(3,11):
        raise RuntimeError('训练环境请使用 Python 3.11 或更新版本，推荐 3.12。')
    event(dict(detail='载入本机 PyTorch 和 NumPy…',percent=0,stage='init'))
    from experiment import Experiment,device_for,VERSION
    from journal import Store,commit,json_bytes
    ex=Experiment(json.loads(blob))
    dev,info=device_for(ex.p['device'])
    trainer_id=program_id()
    key=checksum((job+trainer_id+info['id']).encode('ascii'))
    root=args.cache/key
    last=lookup(root)
    if args.mode=='probe':
        from probe import measure
        def report(stage,n,count,msg):
            event(dict(stage=stage,detail=msg,percent=(n-1)*100/count,step=n,total=count))
        quote=measure(ex,dev,info,report)
        free=shutil.disk_usage(args.cache).free/2**30
        # Allow one verified AC pack per day, round weights, and checkpoint staging.
        expected=round(.5+.005*ex.unique+.22*len(ex.seeds),2)
        prev=None
        if last and last.is_dir() and not (last/'complete').exists():
            saved=Store(last).obj('progress')
            if saved:
                prev={k:saved[k] for k in ('stage','elapsed','percent','detail','fractions')}
                prev['checkpoint']=last.name
                prev['remaining']=sum((1-saved['fractions'].get(k,0.))*s for k,s in quote['stages'].items())
        quote.update(version=VERSION,trainer_id=trainer_id,job_id=job,free_gib=round(free,2),
                     disk_gib=expected,resume=prev)
        commit(args.output,json_bytes(quote))
        event(dict(stage='probe',detail='测速完成，等待确认。',percent=100))
        return
    if (quoted['trainer_id']!=trainer_id or quoted['device']['id']!=info['id']
        or quoted['plan']!=ex.describe() or quoted['version']!=VERSION):
        raise ValueError('设备、训练器、数据或运行环境已更改，请重新测速。')
    if shutil.disk_usage(args.cache).free<quoted['disk_gib']*2**30:
        raise RuntimeError('本地磁盘可用空间不足，无法安全写入训练检查点。')
    from fit import run
    root.mkdir(parents=True,exist_ok=True)
    if args.mode=='resume':
        if (not quoted.get('resume') or not last or not last.is_dir() or
            quoted['resume'].get('checkpoint')!=last.name or (last/'complete').exists()):
            raise RuntimeError('没有匹配的未完成训练，请重新测速。')
        folder=last
    else:
        folder=root/secrets.token_hex(8)
        folder.mkdir()
        commit(root/'active.txt',folder.name.encode('ascii'))
    store=Store(folder)
    # One writer per experiment. The OS closes this handle even on cancellation.
    with (folder/'lock').open('ab+') as lock:
        if os.name=='nt':
            import msvcrt
            lock.seek(0)
            try:msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
            except OSError as exc:raise RuntimeError('本次实验已在另一窗口运行。') from exc
        saved=args.cache/'saved'
        saved.mkdir(exist_ok=True)
        # Make the exact plan available from the desktop even if the window is closed mid-run.
        plan=saved/('pending-'+job[:12]+'-'+folder.name+'-training-plan.json')
        commit(plan,blob)
        store.obj('request',json.loads(blob))
        result=run(ex,job,quoted,dev,store,event)
        encoded=json_bytes(result)
        artifact=dict(format='GridBenchTrained/1',request=blob.decode('utf8'),result=encoded.decode('utf8'),
                      checksum=checksum(blob+b'\n'+encoded))
        name=time.strftime('%Y%m%d-%H%M%S')+'-'+job[:10]+'-'+folder.name[:6]+'-scene.json'
        commit(saved/name,json_bytes(artifact))
        commit(args.output,encoded)
        commit(folder/'complete',checksum(encoded).encode('ascii'))
        try:
            if plan.read_bytes()==blob:plan.unlink()
        except OSError:pass  # The finished scene is already durable.
        event(dict(stage='complete',detail='本机训练和测试已完成，正在复核结果。',percent=100))

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode',choices=('probe','train','resume'),required=True)
    for attr in ('request','output','cache'):parser.add_argument('--'+attr,type=Path,required=True)
    parser.add_argument('--quote',type=Path)
    parser.add_argument('--confirm')
    args=parser.parse_args()
    args.cache.mkdir(parents=True,exist_ok=True)
    try:
        process(args)
    except Exception as e:
        msg=f'{type(e).__name__} {e}'
        if isinstance(e,(ImportError,ModuleNotFoundError)):
            msg='训练环境需要 NumPy 和 PyTorch，请选择已经安装依赖的 python.exe。\n'+msg
        elif 'out of memory' in msg.lower():
            msg='可用内存或显存不足，请释放资源后重新测速，可以继续匹配的检查点。\n'+msg
        print(msg[:1500],file=sys.stderr,flush=True)
        if os.environ.get("GRIDBENCH_DEBUG")=="1":
            import traceback
            traceback.print_exc()
        return 2
    return 0

if __name__=='__main__':
    raise SystemExit(main())

