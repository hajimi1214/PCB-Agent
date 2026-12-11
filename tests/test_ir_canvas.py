import unittest

from pcb_agent.ipc.ir_canvas import pcb_ir_pose_scene


def fact(value, status="observed"):
    return {"status": status, "value": value}


def component(component_id, reference, pose, native_pose_json=None):
    row = {"component_id": component_id, "reference": fact(reference), "pose": pose}
    if native_pose_json is not None:
        row["native_pose_json"] = fact(native_pose_json)
    return row


def pose(x, y, frame_id="board-main", angle="90", convention="counterclockwise_from_x"):
    return fact({
        "position": {
            "x": {"value": x, "unit": "mm"},
            "y": {"value": y, "unit": "mm"},
            "frame_id": frame_id,
        },
        "angle_degrees": angle,
        "angle_convention": convention,
        "side": fact("top"),
        "mirrored_x": fact(False),
    })


class IrCanvasTests(unittest.TestCase):
    def test_projects_only_observed_poses_with_valid_board_coordinates(self):
        payload = {"schema_id": "pcb-agent-project-ir/1", "project": {"boards": [{
            "frames": [
                {"frame_id": "board-main", "kind": "board", "unit": "mm"},
                {"frame_id": "footprint-local", "kind": "footprint_local", "unit": "mm"},
            ],
            "components": [
                component("C1", "U1", pose("1", "2"),
                          native_pose_json=fact('{"coordinate_frame":"unknown","x":"900","y":"800"}')),
                component("C2", "R1", fact({"x": "3"}, "unknown"),
                          native_pose_json={"x": "3", "y": "4"}),
                component("C3", "J1", pose("3", "4", frame_id="footprint-local")),
                component("C4", "D1", pose("NaN", "0")),
            ],
        }]}}

        scene = pcb_ir_pose_scene(payload)

        self.assertEqual(scene["status"], "preview")
        self.assertEqual(scene["frame_id"], "board-main")
        self.assertEqual(scene["unit"], "mm")
        self.assertEqual(scene["bounds"], {"min_x": "1", "min_y": "2", "max_x": "1", "max_y": "2"})
        self.assertEqual(len(scene["items"]), 1)
        self.assertEqual(scene["items"][0]["reference"], "U1")
        self.assertAlmostEqual(scene["items"][0]["x"], 320)
        self.assertAlmostEqual(scene["items"][0]["y"], 130)
        self.assertAlmostEqual(scene["items"][0]["direction_x"], 320)
        self.assertLess(scene["items"][0]["direction_y"], scene["items"][0]["y"])
        self.assertEqual(scene["skipped_count"], 3)
        self.assertEqual({row["reason"] for row in scene["skipped"]}, {
            "pose_not_observed", "board_frame_invalid", "pose_coordinate_invalid",
        })

    def test_positions_remain_visible_when_orientation_facts_are_unknown(self):
        item = component("C1", "U1", pose("1", "2"))
        item["pose"]["value"]["side"] = fact(None, "side_unobserved")
        item["pose"]["value"]["mirrored_x"] = fact(None, "mirror_unobserved")
        scene = pcb_ir_pose_scene({"project": {"boards": [{
            "frames": [{"frame_id": "board-main", "kind": "board", "unit": "mm"}],
            "components": [item],
        }]}})
        self.assertEqual(scene["status"], "preview")
        self.assertEqual(len(scene["items"]), 1)
        self.assertIsNone(scene["items"][0]["direction_x"])
        self.assertIsNone(scene["items"][0]["direction_y"])

    def test_multiple_boards_remain_ambiguous_without_board_selection(self):
        board = {"frames": [], "components": [component("C1", "U1", pose("1", "2"))]}
        scene = pcb_ir_pose_scene({"project": {"boards": [board, board]}})
        self.assertEqual(scene["status"], "unknown")
        self.assertEqual(scene["reason"], "board_selection_ambiguous")
        self.assertEqual(scene["skipped_count"], 2)

    def test_explicit_board_selection_does_not_mix_board_coordinates(self):
        boards = [{"board_id": board_id,
                   "frames": [{"frame_id": "board-main", "kind": "board", "unit": "mm"}],
                   "components": [component("C1", reference, pose(x, "2"))]}
                  for board_id, reference, x in (("main", "U1", "1"), ("daughter", "U2", "900"))]
        payload = {"project": {"boards": boards}}
        first = pcb_ir_pose_scene(payload, board_id="main")
        second = pcb_ir_pose_scene(payload, board_id="daughter")
        self.assertEqual([row["reference"] for row in first["items"]], ["U1"])
        self.assertEqual([row["reference"] for row in second["items"]], ["U2"])
        self.assertEqual(first["bounds"]["min_x"], "1")
        self.assertEqual(second["bounds"]["min_x"], "900")
        self.assertEqual(pcb_ir_pose_scene(payload, board_id="missing")["reason"], "board_selection_not_found")
        self.assertEqual(pcb_ir_pose_scene({"project": {"boards": [boards[0], boards[0]]}},
                                           board_id="main")["reason"], "board_selection_ambiguous")


if __name__ == "__main__":
    unittest.main()
