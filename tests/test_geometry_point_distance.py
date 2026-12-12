"""Focused contract tests for the point-to-point geometry measurement."""
import unittest

from pcb_agent.core.geometry import GeometryError, evaluate_geometry


class PointDistanceTests(unittest.TestCase):
    def request(self, points, *, unit="mm", uncertainty="0"):
        return {
            "operation": "point_distance",
            "context": {"board_id": "demo-board", "frame_id": "board", "unit": unit},
            "precision": {"quantum": "0.001", "tolerance": "0", "uncertainty": uncertainty},
            "points": points,
        }

    def test_returns_decimal_distance_in_explicit_context_unit(self):
        result = evaluate_geometry(self.request([["0", "0"], ["3", "4"]]))

        self.assertEqual(result["distance"], "5")
        self.assertEqual(result["distance_unit"], "mm")
        self.assertEqual(result["scope"], "geometry_measurement_not_drc_or_clearance")

    def test_rejects_ambiguous_point_count_and_nonzero_uncertainty(self):
        for points in ([ ["0", "0"] ], [["0", "0"], ["1", "1"], ["2", "2"]]):
            with self.subTest(points=points), self.assertRaisesRegex(GeometryError, "two_points_required"):
                evaluate_geometry(self.request(points))

        with self.assertRaisesRegex(GeometryError, "coordinate_uncertainty_unresolved"):
            evaluate_geometry(self.request([["0", "0"], ["1", "1"]], uncertainty="0.01"))

    def test_rejects_non_decimal_coordinates(self):
        with self.assertRaisesRegex(GeometryError, "decimal_required"):
            evaluate_geometry(self.request([[0.0, "0"], ["1", "1"]]))


if __name__ == "__main__":
    unittest.main()
