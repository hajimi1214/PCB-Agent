import unittest
from unittest.mock import patch

from pcb_agent.ipc import launcher
from pcb_agent.ipc.launcher import KernelRunner


class FakeServer:
    def __init__(self, **kwargs):
        self.arguments = kwargs
        self.bound_port = 49621 if kwargs["port"] == 0 else kwargs["port"]
        self.pairing_token = "p" * 43

    async def start(self):
        pass

    async def close(self):
        pass


class KernelLauncherTests(unittest.TestCase):
    def test_runner_starts_only_the_model_validation_service(self):
        servers = []

        def make_server(**kwargs):
            server = FakeServer(**kwargs)
            servers.append(server)
            return server

        runner = KernelRunner(port=0)
        with patch.object(launcher, "KernelServer", side_effect=make_server):
            runner.start()
            event, result = runner.events.get(timeout=5)
            self.assertEqual(event, "ready")
            port, token = result
            runner.stop()
            runner.thread.join(timeout=5)

        self.assertFalse(runner.thread.is_alive())
        self.assertEqual(runner.events.get(timeout=1), ("stopped", None))
        self.assertEqual(port, 49621)
        self.assertEqual(token, "p" * 43)
        self.assertEqual(servers[0].arguments, {"allowed_origins": ["https://client"], "port": 0})
        self.assertFalse(hasattr(servers[0], "native_copy_provider"))
        self.assertFalse(hasattr(launcher, "FixedRuntime"))


if __name__ == "__main__":
    unittest.main()
