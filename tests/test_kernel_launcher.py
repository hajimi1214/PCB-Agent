import unittest

from pcb_agent.ipc.launcher import KernelRunner


class KernelLauncherTests(unittest.TestCase):
    def test_runner_starts_real_listener_and_stops(self):
        runner = KernelRunner("https://pro.lceda.cn", port=0)
        runner.start()
        try:
            event, result = runner.events.get(timeout=5)
            self.assertEqual(event, "ready")
            port, token = result
            self.assertGreater(port, 0)
            self.assertGreaterEqual(len(token), 43)
        finally:
            runner.stop()
            runner.thread.join(timeout=5)
        self.assertFalse(runner.thread.is_alive())
        self.assertEqual(runner.events.get(timeout=1), ("stopped", None))


if __name__ == "__main__":
    unittest.main()
