import unittest
from decimal import Decimal

from pcb_agent.core.geometry import Capsule, Circle, GeometryError
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import Fact, Geometry, LengthUnit, Point2D, Quantity, ShapeKind
from pcb_agent.core.ir_geometry import ir_geometry_to_shape


def known(value):
    return Fact(EvidenceStatus.OBSERVED, value)


def point(x, y, frame_id="board"):
    return Point2D(Quantity(Decimal(x), LengthUnit.MIL),
                   Quantity(Decimal(y), LengthUnit.MIL), frame_id)


class IrGeometryShapeTests(unittest.TestCase):
    def test_segment_becomes_capsule_with_half_width_radius(self):
        geometry = Geometry(
            ShapeKind.SEGMENT,
            "board",
            points=(point("1", "2"), point("5", "2")),
            width=known(Quantity(Decimal("6"), LengthUnit.MIL)),
        )

        result = ir_geometry_to_shape(geometry, "board-1")

        self.assertIsInstance(result, Capsule)
        self.assertEqual(result.radius, Decimal("3"))
        self.assertEqual(result.centerline.start.x, Decimal("1"))
        self.assertEqual(result.centerline.end.x, Decimal("5"))
        self.assertEqual(result.centerline.start.board_id, "board-1")

    def test_via_outer_radius_becomes_circle(self):
        geometry = Geometry(
            ShapeKind.VIA,
            "board",
            center=known(point("12", "34")),
            radius=known(Quantity(Decimal("20"), LengthUnit.MIL)),
        )

        result = ir_geometry_to_shape(geometry, "board-1")

        self.assertIsInstance(result, Circle)
        self.assertEqual(result.center.x, Decimal("12"))
        self.assertEqual(result.radius, Decimal("20"))

    def test_unknown_segment_width_is_rejected(self):
        geometry = Geometry(
            ShapeKind.SEGMENT,
            "board",
            points=(point("0", "0"), point("1", "0")),
            width=Fact(EvidenceStatus.UNKNOWN, None, (), ("native_width_not_observed",)),
        )

        with self.assertRaisesRegex(GeometryError, "geometry_width_unknown"):
            ir_geometry_to_shape(geometry, "board-1")

    def test_arc_is_rejected_until_center_and_sweep_are_supported(self):
        geometry = Geometry(ShapeKind.ARC, "board", points=(point("0", "0"), point("1", "1")))

        with self.assertRaisesRegex(GeometryError, "arc_geometry_unsupported"):
            ir_geometry_to_shape(geometry, "board-1")

    def test_circle_radius_unit_must_match_center_frame(self):
        geometry = Geometry(
            ShapeKind.CIRCLE,
            "board",
            center=known(point("0", "0")),
            radius=known(Quantity(Decimal("1"), LengthUnit.MM)),
        )

        with self.assertRaisesRegex(GeometryError, "unit_conversion_required"):
            ir_geometry_to_shape(geometry, "board-1")


if __name__ == "__main__":
    unittest.main()
