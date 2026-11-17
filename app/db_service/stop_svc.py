"""停止数据服务后台进程。"""
from pathlib import Path
import os, signal
pid_file = Path(__file__).parent / "svc.pid"
if not pid_file.exists():
    print("no svc.pid")
else:
    pid = int(pid_file.read_text(encoding="utf-8").strip())
    try:
        os.kill(pid, signal.SIGTERM)
        print(f"stopped PID={pid}")
    except ProcessLookupError:
        print(f"PID={pid} not running")
    pid_file.unlink()
