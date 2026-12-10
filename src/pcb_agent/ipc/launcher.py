"""Visible launcher for the local read-only validation kernel."""
from __future__ import annotations

import asyncio
from queue import Empty, Queue
import threading

from .service import KernelServer, KernelTaskError


class KernelRunner:
    def __init__(self, origin: str = "", *, port: int = 49_621):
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
        ttk.Label(frame, text="启动本地确定性计算内核（model.validate、geometry.evaluate）；不会启动或控制 EDA。",
                  wraplength=520).grid(sticky="w", pady=(10, 12))

        self.origin = tk.StringVar(value="")
        ttk.Label(frame, text="允许连接的 EDA Origin").grid(sticky="w")
        self.origin_entry = ttk.Entry(frame, textvariable=self.origin, width=64)
        self.origin_entry.grid(sticky="ew", pady=(4, 0))

        buttons = ttk.Frame(frame)
        buttons.grid(sticky="w", pady=14)
        self.start_button = ttk.Button(buttons, text="启动只读内核", command=self.start)
        self.start_button.grid(row=0, column=0, padx=(0, 8))
        self.copy_button = ttk.Button(buttons, text="复制配对码", command=self.copy_token, state="disabled")
        self.copy_button.grid(row=0, column=1, padx=(0, 8))
        self.stop_button = ttk.Button(buttons, text="停止内核", command=self.stop, state="disabled")
        self.stop_button.grid(row=0, column=2)

        self.status = tk.StringVar(value="尚未启动。仅监听本机 127.0.0.1:49621。")
        ttk.Label(frame, textvariable=self.status, wraplength=520).grid(sticky="w")
        self.manual_token = tk.StringVar(value="")
        self.manual_token_frame = ttk.Frame(frame)
        ttk.Label(self.manual_token_frame, text="剪贴板不可用，请选中下方配对码手动复制：").grid(sticky="w")
        ttk.Entry(self.manual_token_frame, textvariable=self.manual_token, width=64,
                  state="readonly").grid(sticky="ew", pady=(4, 0))
        self.manual_token_frame.grid_remove()
        ttk.Label(frame, text="没有可信的当前 IFrame 工程绑定；CLI 会话或手填身份不授权写入。"
                        "停止内核不会关闭任何 EDA 窗口。配对码只保存在本次进程内存。",
                  wraplength=520).grid(sticky="w", pady=(12, 0))
        root.after(100, self.poll)

    def start(self):
        if self.runner is not None:
            return
        origin = self.origin.get().strip()
        if not origin:
            self.status.set("请先从插件面板复制当前 IFrame Origin 并粘贴到此处，再启动内核。")
            return
        if origin == "null":
            self.status.set("当前 IFrame Origin 为 null（不透明来源），本机内核无法接受；请在提供可信非 null Origin 的扩展环境中使用。")
            return
        self.runner = KernelRunner(origin)
        self.token = None
        self.start_button.configure(state="disabled")
        self.copy_button.configure(state="disabled")
        self.stop_button.configure(state="normal")
        self.origin_entry.configure(state="disabled")
        self.status.set("正在启动只读模型校验内核…")
        self.runner.start()

    def copy_token(self):
        if self.token is None or self.closing:
            return
        try:
            self.root.clipboard_clear()
            self.root.clipboard_append(self.token)
        except Exception:
            self.manual_token.set(self.token)
            self.manual_token_frame.grid(sticky="ew", pady=(8, 0))
            self.status.set("系统剪贴板不可用；请从下方选中配对码手动复制。配对码仅用于本次进程。")
            return
        self._clear_manual_token()
        self.status.set("内核配对码已复制；仅用于本次内核进程。")

    def _clear_manual_token(self):
        self.manual_token.set("")
        self.manual_token_frame.grid_remove()

    def stop(self):
        if self.runner is not None:
            self.runner.stop()
            self.token = None
            self._clear_manual_token()
            self.copy_button.configure(state="disabled")
            self.stop_button.configure(state="disabled")
            self.status.set("正在停止内核…EDA 窗口不受影响。")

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
                        self.stop_button.configure(state="normal")
                        self.status.set(f"本地内核已启动：127.0.0.1:{port}；开放 PCB-IR 校验与几何关系试算。")
                    elif event == "error":
                        self.status.set({
                            "service_port_unavailable": "端口 49621 已被占用。",
                            "invalid_origin": "Origin 无效。请输入完整来源地址，不带路径、尾部斜杠或通配符。",
                        }.get(value, f"本地内核启动失败（{value}）。"))
                    elif event == "stopped":
                        self.runner = None
                        self.token = None
                        self._clear_manual_token()
                        self.copy_button.configure(state="disabled")
                        self.stop_button.configure(state="disabled")
                        self.start_button.configure(state="normal")
                        self.origin_entry.configure(state="normal")
                        if self.status.get().startswith("正在停止"):
                            self.status.set("本地内核已停止；EDA 窗口不受影响。")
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
