"""以独立后台进程启动数据服务（DETACHED，脱离本脚本父进程），写 PID 便于停止。"""
import subprocess, sys, os, time
from pathlib import Path

here = Path(__file__).parent
log_out = here / "svc.log"
log_err = here / "svc.err"
pid_file = here / "svc.pid"

# DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP：Windows 下彻底脱离，父脚本退出后子进程常驻
DETACHED = 0x00000008 | 0x00000200
out_fp = open(log_out, "ab")
err_fp = open(log_err, "ab")
proc = subprocess.Popen(
    [sys.executable, "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8790"],
    cwd=str(here), stdout=out_fp, stderr=err_fp,
    creationflags=DETACHED, close_fds=True,
)
pid_file.write_text(str(proc.pid), encoding="utf-8")
print(f"launched uvicorn PID={proc.pid}, logs -> svc.log/svc.err")
