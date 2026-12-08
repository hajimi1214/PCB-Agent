"""Small desktop launcher; pairing material stays in memory and out of stdout."""
from __future__ import annotations

import asyncio
from queue import Empty, Queue
import threading

from .service import KernelServer, KernelTaskError


class KernelRunner:
    def __init__(self, origin: str, *, port: int = 49621):
        self.origin = origin
        self.port = port
        self.events: Queue = Queue()
        self.stop_requested = threading.Event()
        self.thread = threading.Thread(target=self._run, name="pcb-agent-kernel", daemon=True)

    def start(self):
        self.thread.start()

    def stop(self):
        self.stop_requested.set()

    def _run(self):
        try:
            asyncio.run(self._serve())
        except KernelTaskError as error:
            self.events.put(("error", error.code))
        except ValueError:
            self.events.put(("error", "invalid_origin"))
        except Exception:
            self.events.put(("error", "kernel_start_failed"))
        finally:
            self.events.put(("stopped", None))

    async def _serve(self):
        server = KernelServer(allowed_origins=[self.origin], port=self.port)
        try:
            await server.start()
            self.events.put(("ready", (server.bound_port, server.pairing_token)))
            while not self.stop_requested.is_set():
                await asyncio.sleep(0.1)
        finally:
            await server.close()


class KernelLauncher:
    def __init__(self, root):
        import tkinter as tk
        from tkinter import ttk

        self.root = root
        self.runner = None
        self.token = None
        self.closing = False
        root.title("PCB-Agent 本地内核")
        root.resizable(False, False)
        root.protocol("WM_DELETE_WINDOW", self.close)
        frame = ttk.Frame(root, padding=20)
        frame.grid(sticky="nsew")
        ttk.Label(frame, text="PCB-Agent 本地内核", font=("Microsoft YaHei UI", 15, "bold")).grid(sticky="w")
        ttk.Label(frame, text="1. 启动内核    2. 复制配对码    3. 在 EDA 插件中粘贴并连接").grid(sticky="w", pady=(10, 16))
        ttk.Label(frame, text="允许连接的 EDA Origin").grid(sticky="w")
        self.origin = tk.StringVar(value="https://pro.lceda.cn")
        self.origin_entry = ttk.Entry(frame, textvariable=self.origin, width=58)
        self.origin_entry.grid(sticky="ew", pady=(4, 4))
        ttk.Label(frame, text="预填嘉立创中国站地址；应与安装客户端实际发出的 Origin 一致。", wraplength=480).grid(sticky="w")
        buttons = ttk.Frame(frame)
        buttons.grid(sticky="w", pady=16)
        self.start_button = ttk.Button(buttons, text="启动内核", command=self.start)
        self.start_button.grid(row=0, column=0, padx=(0, 8))
        self.copy_button = ttk.Button(buttons, text="复制配对码", command=self.copy_token, state="disabled")
        self.copy_button.grid(row=0, column=1, padx=(0, 8))
        self.stop_button = ttk.Button(buttons, text="停止", command=self.stop, state="disabled")
        self.stop_button.grid(row=0, column=2)
        self.status = tk.StringVar(value="尚未启动。仅监听本机 127.0.0.1:49621。")
        ttk.Label(frame, textvariable=self.status, wraplength=480).grid(sticky="w")
        ttk.Label(frame, text="配对码每次启动更新。请勿把配对码粘贴到日志、聊天或工程文件。", wraplength=480).grid(sticky="w", pady=(12, 0))
        root.after(100, self.poll)

    def start(self):
        if self.runner is not None:
            return
        self.runner = KernelRunner(self.origin.get().strip())
        self.token = None
        self.origin_entry.configure(state="disabled")
        self.start_button.configure(state="disabled")
        self.stop_button.configure(state="normal")
        self.status.set("正在启动…")
        self.runner.start()

    def copy_token(self):
        if self.token is None or self.closing:
            return
        self.root.clipboard_clear()
        self.root.clipboard_append(self.token)
        self.status.set("配对码已复制。请在 EDA 的 PCB-Agent 面板中粘贴并连接。")

    def stop(self):
        if self.runner is not None:
            self.runner.stop()
            self.token = None
            self.copy_button.configure(state="disabled")
            self.stop_button.configure(state="disabled")
            self.status.set("正在停止…")

    def close(self):
        self.closing = True
        if self.runner is None:
            self.root.destroy()
        else:
            self.stop()

    def poll(self):
        if self.runner is not None:
            try:
                while True:
                    event, value = self.runner.events.get_nowait()
                    if event == "ready" and not self.runner.stop_requested.is_set():
                        port, self.token = value
                        self.copy_button.configure(state="normal")
                        self.status.set(f"已启动：127.0.0.1:{port}。复制配对码后连接插件。")
                    elif event == "error":
                        self.status.set({
                            "service_port_unavailable": "端口 49621 已被占用，请停止此前启动的内核后重试。",
                            "invalid_origin": "Origin 无效。请输入完整来源地址，不带路径、尾部斜杠或通配符。",
                        }.get(value, "内核启动失败，请检查安装的 Python 与项目依赖。"))
                    elif event == "stopped":
                        self.token = None
                        self.runner = None
                        self.copy_button.configure(state="disabled")
                        self.stop_button.configure(state="disabled")
                        self.start_button.configure(state="normal")
                        self.origin_entry.configure(state="normal")
                        if self.status.get() == "正在停止…":
                            self.status.set("内核已停止；重新启动将生成新的配对码。")
                        break
            except Empty:
                pass
        if self.closing and self.runner is None:
            self.root.destroy()
        else:
            self.root.after(100, self.poll)


def main():
    import tkinter as tk

    root = tk.Tk()
    KernelLauncher(root)
    root.mainloop()


if __name__ == "__main__":
    main()
