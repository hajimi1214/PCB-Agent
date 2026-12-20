import copy
from decimal import Decimal
from fractions import Fraction
import unittest

from pcb_agent.core.placement import PlacementError, _parse_problem, optimize_placement


def problem():
    return {
        "board": {"board_id": "board-a", "frame_id": "board-frame", "unit": "mm",
                  "x": "0", "y": "0", "width": "16", "height": "10"},
        "grid_pitch": "1",
        "clearance": "0.5",
        "components": [
            {"reference": "U1", "width": "3", "height": "2", "pose": {"x": "2", "y": "2", "rotation": 0}},
            {"reference": "R1", "width": "1.2", "height": "0.8", "pose": {"x": "4", "y": "3", "rotation": 90}},
            {"reference": "C1", "width": "1.2", "height": "0.8"},
            {"reference": "J1", "width": "2", "height": "2", "pose": {"x": "14", "y": "8", "rotation": 0}, "locked": True},
        ],
        "nets": [
            {"name": "POWER", "components": ["U1", "C1"], "weight": "3"},
            {"name": "SIGNAL", "components": ["U1", "R1"], "weight": "1"},
        ],
        "functional_groups": [{"name": "power-stage", "components": ["U1", "R1", "C1"], "weight": "2"}],
    }


class PlacementEngineTests(unittest.TestCase):
    def test_generates_hard_legal_candidate_and_preserves_locked_pose(self):
        source = problem()
        result = optimize_placement(source)

        self.assertEqual(result["status"], "candidate")
        self.assertTrue(result["feasible"])
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])
        placements = {item["reference"]: item for item in result["placements"]}
        self.assertEqual(len(placements), 4)
        self.assertEqual(placements["J1"]["center"]["x"], "14")
        self.assertEqual(placements["J1"]["center"]["y"], "8")
        self.assertEqual(placements["J1"]["rotation_degrees"], 0)
        values = list(placements.values())
        for item in values:
            x = float(item["center"]["x"])
            y = float(item["center"]["y"])
            width = float(item["envelope"]["width"])
            height = float(item["envelope"]["height"])
            self.assertGreaterEqual(x - width / 2, 0)
            self.assertGreaterEqual(y - height / 2, 0)
            self.assertLessEqual(x + width / 2, 16)
            self.assertLessEqual(y + height / 2, 10)
        for index, item in enumerate(values):
            a = item["center"]
            aw, ah = float(item["envelope"]["width"]), float(item["envelope"]["height"])
            for other in values[index + 1:]:
                b = other["center"]
                bw, bh = float(other["envelope"]["width"]), float(other["envelope"]["height"])
                overlap_x = abs(float(a["x"]) - float(b["x"])) < (aw + bw) / 2 + 0.5
                overlap_y = abs(float(a["y"]) - float(b["y"])) < (ah + bh) / 2 + 0.5
                self.assertFalse(overlap_x and overlap_y)

    def test_result_is_reproducible(self):
        source = problem()
        first = optimize_placement(source)
        second = optimize_placement(copy.deepcopy(source))
        self.assertEqual(first, second)

    def test_connectivity_and_group_hints_change_the_objective(self):
        source = problem()
        without_hints = copy.deepcopy(source)
        without_hints["nets"] = []
        without_hints["functional_groups"] = []
        guided = optimize_placement(source)
        unguided = optimize_placement(without_hints)
        self.assertNotEqual(guided["candidate_id"], unguided["candidate_id"])
        self.assertGreater(float(guided["objective"]["weighted_hpwl"]), 0)
        self.assertGreater(float(guided["objective"]["functional_group_spread"]), 0)
        self.assertEqual(float(unguided["objective"]["weighted_hpwl"]), 0)
        self.assertEqual(float(unguided["objective"]["functional_group_spread"]), 0)

    def test_missing_real_dimensions_are_rejected_instead_of_guessed(self):
        source = problem()
        del source["components"][0]["width"]
        with self.assertRaises(PlacementError) as error:
            optimize_placement(source)
        self.assertEqual(error.exception.code, "placement_component_dimensions_required")

    def test_locked_collision_and_unplaceable_component_fail_closed(self):
        source = problem()
        source["components"] = [
            {"reference": "U1", "width": "2", "height": "2", "pose": {"x": "3", "y": "3"}, "locked": True},
            {"reference": "U2", "width": "2", "height": "2", "pose": {"x": "3", "y": "3"}, "locked": True},
        ]
        source["nets"] = []
        source["functional_groups"] = []
        with self.assertRaises(PlacementError) as error:
            optimize_placement(source)
        self.assertEqual(error.exception.code, "placement_locked_components_overlap")

        source["components"] = [{"reference": "BIG", "width": "20", "height": "2"}]
        result = optimize_placement(source)
        self.assertEqual(result["status"], "infeasible")
        self.assertFalse(result["feasible"])

    def test_rotation_is_selected_when_board_aspect_requires_it(self):
        source = {
            "board": {"board_id": "narrow", "frame_id": "f", "unit": "mm",
                      "x": "0", "y": "0", "width": "2", "height": "4"},
            "grid_pitch": "0.5",
            "components": [{"reference": "U1", "width": "3", "height": "1",
                             "allowed_rotations": [0, 90]}],
        }
        result = optimize_placement(source)
        self.assertTrue(result["feasible"])
        self.assertEqual(result["placements"][0]["rotation_degrees"], 90)

    def test_explicit_keepout_and_edge_clearance_are_hard_constraints(self):
        source = {
            "board": {"board_id": "b", "frame_id": "f", "unit": "mm",
                      "x": "0", "y": "0", "width": "10", "height": "6"},
            "grid_pitch": "1",
            "edge_clearance": "1",
            "keepouts": [{"x": "4", "y": "0", "width": "2", "height": "6"}],
            "components": [{"reference": "U1", "width": "2", "height": "2"}],
        }
        result = optimize_placement(source)
        placement = result["placements"][0]
        self.assertGreaterEqual(float(placement["center"]["x"]) - 1, 1)
        self.assertLessEqual(float(placement["center"]["x"]) + 1, 9)
        left, right = float(placement["center"]["x"]) - 1, float(placement["center"]["x"]) + 1
        self.assertTrue(right <= 4 or left >= 6)

    def test_concave_outline_rejects_a_box_crossed_by_the_board_edge(self):
        source = {
            "board": {"board_id": "b", "frame_id": "f", "unit": "mm",
                      "x": "0", "y": "0", "width": "10", "height": "10",
                      "outline": {"frame_id": "f", "unit": "mm",
                                   "outer": [["0", "0"], ["10", "0"], ["10", "4"],
                                              ["6", "4"], ["6", "6"], ["10", "6"],
                                              ["10", "10"], ["0", "10"]],
                                   "holes": []}},
            "grid_pitch": "1",
            "components": [{"reference": "U1", "width": "2", "height": "4",
                              "pose": {"x": "6", "y": "5"}, "locked": True}],
        }

        with self.assertRaises(PlacementError) as error:
            optimize_placement(source)

        self.assertEqual(error.exception.code, "placement_locked_component_out_of_bounds")

    def test_polygon_hole_contact_is_rejected_and_edge_clearance_is_applied(self):
        source = {
            "board": {"board_id": "b", "frame_id": "f", "unit": "mm",
                      "x": "0", "y": "0", "width": "10", "height": "10",
                      "outline": {"frame_id": "f", "unit": "mm",
                                   "outer": [["0", "0"], ["10", "0"],
                                              ["10", "10"], ["0", "10"]],
                                   "holes": [[["4", "4"], ["6", "4"],
                                                ["6", "6"], ["4", "6"]]]}},
            "grid_pitch": "1",
            "components": [{"reference": "U1", "width": "2", "height": "2",
                              "pose": {"x": "3", "y": "5"}, "locked": True}],
        }

        with self.assertRaises(PlacementError) as error:
            optimize_placement(source)

        self.assertEqual(error.exception.code, "placement_locked_component_out_of_bounds")
        source["board"]["outline"]["holes"] = []
        source["components"][0]["pose"]["x"] = "2"
        source["edge_clearance"] = "1"
        result = optimize_placement(source)
        self.assertTrue(result["feasible"])
        self.assertEqual(result["placements"][0]["center"]["x"], "2")

    def test_rectangular_edge_clearance_is_applied_once(self):
        source = {
            "board": {"board_id": "b", "frame_id": "f", "unit": "mm",
                      "x": "0", "y": "0", "width": "10", "height": "10"},
            "grid_pitch": "1",
            "edge_clearance": "1",
            "components": [{"reference": "U1", "width": "2", "height": "2",
                              "pose": {"x": "2", "y": "2"}, "locked": True}],
        }

        result = optimize_placement(source)

        self.assertTrue(result["feasible"])
        self.assertEqual(result["placements"][0]["center"]["x"], "2")
        self.assertEqual(result["placements"][0]["center"]["y"], "2")

    def test_polygon_outline_rejects_incomplete_or_invalid_contract_facts(self):
        source = {
            "board": {"board_id": "b", "frame_id": "f", "unit": "mm",
                      "x": "0", "y": "0", "width": "10", "height": "10",
                      "outline": {"frame_id": "f", "unit": "mm",
                                   "outer": [["0", "0"], ["10", "10"],
                                              ["0", "10"], ["10", "0"]],
                                   "holes": []}},
            "grid_pitch": "1",
            "components": [{"reference": "U1", "width": "1", "height": "1"}],
        }
        with self.assertRaises(PlacementError) as self_intersection:
            _parse_problem(source)
        self.assertEqual(self_intersection.exception.code, "placement_outline_invalid")

        source["board"]["outline"]["outer"] = [["0", "0"], ["10", "0"],
                                                     ["10", "10"], ["0", "10"]]
        source["board"]["outline"]["frame_id"] = "other"
        with self.assertRaises(PlacementError) as frame_mismatch:
            _parse_problem(source)
        self.assertEqual(frame_mismatch.exception.code, "placement_outline_frame_mismatch")

        source["board"]["outline"]["frame_id"] = "f"
        source["board"]["outline"]["unit"] = "mil"
        with self.assertRaises(PlacementError) as unit_mismatch:
            _parse_problem(source)
        self.assertEqual(unit_mismatch.exception.code, "placement_outline_unit_mismatch")

        source["board"]["outline"]["unit"] = "mm"
        del source["board"]["outline"]["holes"]
        with self.assertRaises(PlacementError) as missing_holes:
            _parse_problem(source)
        self.assertEqual(missing_holes.exception.code, "placement_outline_invalid")

        source["board"]["outline"]["holes"] = [
            [["9", "4"], ["11", "4"], ["11", "6"], ["9", "6"]],
        ]
        with self.assertRaises(PlacementError) as hole_outside_outer:
            _parse_problem(source)
        self.assertEqual(hole_outside_outer.exception.code, "placement_outline_invalid")

    def test_exact_keepout_bounds_preserve_sub_precision_width(self):
        source = {
            "board": {"board_id": "b", "frame_id": "f", "unit": "mm",
                      "x": "0", "y": "0", "width": "10", "height": "6"},
            "grid_pitch": "1",
            "edge_clearance": "0",
            "keepouts": [{"bounds_mm": {
                "min_x": "4", "min_y": "0",
                "max_x": "4.000000000000000000000000000001", "max_y": "6",
            }}],
            "components": [{"reference": "U1", "width": "1", "height": "1"}],
        }

        result = optimize_placement(source)

        self.assertTrue(result["feasible"])
        for placement in result["placements"]:
            center_x = Decimal(placement["center"]["x"])
            self.assertTrue(center_x + Decimal("0.5") <= Decimal("4") or
                            center_x - Decimal("0.5") >=
                            Decimal("4.000000000000000000000000000001"))

    def test_legacy_keepout_width_uses_exact_decimal_sum(self):
        source = {
            "board": {"board_id": "b", "frame_id": "f", "unit": "mm",
                      "x": "0", "y": "0", "width": "10", "height": "6"},
            "grid_pitch": "1",
            "keepouts": [{"x": "4", "y": "0",
                            "width": "1e-60", "height": "6"}],
            "components": [{"reference": "U1", "width": "1", "height": "1"}],
        }

        board, _, _, _ = _parse_problem(source)

        self.assertEqual(board.keepouts[0][2], Fraction(Decimal("4")) + Fraction(Decimal("1e-60")))

    def test_keepout_decimal_exponent_is_bounded_before_fraction_conversion(self):
        source = {
            "board": {"board_id": "b", "frame_id": "f", "unit": "mm",
                      "x": "0", "y": "0", "width": "10", "height": "6"},
            "grid_pitch": "1",
            "keepouts": [{"x": "4", "y": "0",
                            "width": "1e-1000000", "height": "6"}],
            "components": [{"reference": "U1", "width": "1", "height": "1"}],
        }

        with self.assertRaises(PlacementError) as error:
            _parse_problem(source)

        self.assertEqual(error.exception.code, "placement_keepout_invalid")

    def test_bounds_mm_keepout_converts_to_declared_board_unit(self):
        source = {
            "board": {"board_id": "b", "frame_id": "f", "unit": "mil",
                      "x": "0", "y": "0", "width": "400", "height": "240"},
            "grid_pitch": "40",
            "keepouts": [{"bounds_mm": {"min_x": "2.54", "min_y": "0",
                                               "max_x": "5.08", "max_y": "6.096"}}],
            "components": [{"reference": "U1", "width": "40", "height": "40",
                               "pose": {"x": "20", "y": "120", "rotation": 0},
                               "locked": True}],
        }

        expected_bounds = {
            "mm": (Fraction(127, 50), Fraction(0), Fraction(127, 25), Fraction(762, 125)),
            "mil": (Fraction(100), Fraction(0), Fraction(200), Fraction(240)),
            "inch": (Fraction(1, 10), Fraction(0), Fraction(1, 5), Fraction(6, 25)),
            "um": (Fraction(2540), Fraction(0), Fraction(5080), Fraction(6096)),
        }
        for unit, expected in expected_bounds.items():
            candidate = copy.deepcopy(source)
            candidate["board"]["unit"] = unit
            board, _, _, _ = _parse_problem(candidate)
            with self.subTest(unit=unit):
                self.assertEqual(board.keepouts[0], expected)

        result = optimize_placement(source)

        self.assertTrue(result["feasible"])
        self.assertEqual(result["placements"][0]["center"]["x"], "20")


if __name__ == "__main__":
    unittest.main()
