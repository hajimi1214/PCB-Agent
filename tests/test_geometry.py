"""Independent analytical cases for the bounded geometry contract."""
from decimal import Decimal as D, localcontext
import copy
import json
import unittest

from pcb_agent.core.geometry import (
    AABB, Arc, Capsule, Circle, Frame, FrameGraph, GeometryError, LayerShape,
    Point, Polygon, PrecisionProfile, Segment, Transform, bounds, convert,
    evaluate_geometry, geometry_relation, number, point_in_polygon,
    polygon_area, rotated_rectangle, sin_cos,
)


def p(x, y, frame="board", board="b1", unit="mm", error="0"):
    return Point(D(x), D(y), frame, board, unit, D(error))


EXACT = PrecisionProfile(D("0.001"), D(0))


class GeometryTests(unittest.TestCase):
    def test_unit_conversion_exact(self):
        self.assertEqual(convert(D(1000), "mil", "mm"), D("25.4"))
        self.assertEqual(convert(D(1), "10mil", "um"), D(254))
        with self.assertRaisesRegex(GeometryError, "length_unit_unsupported"):
            convert(D(1), "V", "mm")

    def test_rejects_floats_nonfinite_bool_and_unbounded_numbers(self):
        for value in (1.0, True, "NaN", "Infinity", "1e999999", "1e-999999", "x", "0"*100):
            with self.subTest(value=repr(value)):
                with self.assertRaises(GeometryError):
                    number(value)

    def test_derived_precision_bounds_reject_unbounded_error_and_transform(self):
        with self.assertRaisesRegex(GeometryError, "coordinate_invalid"):
            p(0, 0, error="1e999999")
        with self.assertRaisesRegex(GeometryError, "transform_invalid"):
            Transform(a=D("1e-999999"))

    def test_cardinal_mirror_and_inverse(self):
        transform = Transform.pose(D(10), D(20), D(90), mirror_x=True)
        result = transform.apply(p(2, 3), "board", "mm")
        self.assertEqual((result.x, result.y), (D(7), D(18)))
        restored = transform.inverse().apply(result, "board", "mm")
        self.assertEqual((restored.x, restored.y, restored.error), (D(2), D(3), D(0)))

    def test_arbitrary_rotation_error_bound_and_inverse(self):
        sine, cosine, error = sin_cos(D(30))
        self.assertLess(abs(sine-D("0.5")), error)
        with localcontext() as ctx:
            ctx.prec = 60
            self.assertLess(abs(cosine-D(3).sqrt()/2), error)
        transform = Transform.pose(D(10),D(-4),D(30))
        transformed = transform.apply(p(4,7), "board", "mm")
        restored = transform.inverse().apply(transformed,"board","mm")
        self.assertLessEqual(abs(restored.x-D(4)),restored.error)
        self.assertLessEqual(abs(restored.y-D(7)),restored.error)

    def test_rotation_independent_of_callers_decimal_context(self):
        with localcontext() as ctx:
            ctx.prec = 12
            first = Transform.pose(D(1),D(2),D(37)).apply(p(3,4),"board","mm")
        with localcontext() as ctx:
            ctx.prec = 45
            second = Transform.pose(D(1),D(2),D(37)).apply(p(3,4),"board","mm")
        self.assertEqual(first, second)

    def test_frame_chain_and_units(self):
        graph = FrameGraph((Frame("root","b1","mm"),
                            Frame("footprint","b1","mil","root",Transform.pose(D(10),D(20),D(90))),
                            Frame("pad","b1","mil","footprint",Transform(tx=D(100)))))
        transformed = graph.transform_point(p(0,0,"pad",unit="mil"), "root")
        self.assertEqual((transformed.x, transformed.y),(D(10),D("22.54")))
        restored = graph.transform_point(transformed,"pad")
        self.assertEqual((restored.x,restored.y),(D(0),D(0)))

    def test_frame_cycle_disconnected_and_cross_board(self):
        with self.assertRaisesRegex(GeometryError,"frame_cycle"):
            FrameGraph((Frame("a","b1","mm","b",Transform()),Frame("b","b1","mm","a",Transform())))
        with self.assertRaisesRegex(GeometryError,"cross_board_operation"):
            FrameGraph((Frame("a","b1","mm","b",Transform()),Frame("b","b2","mm")))
        graph = FrameGraph((Frame("a","b1","mm"),Frame("b","b1","mm")))
        with self.assertRaisesRegex(GeometryError,"frames_disconnected"):
            graph.transform_point(p(0,0,"a"),"b")

    def test_identity_mismatch_never_implicitly_transforms(self):
        for other in (p(1,1,"other"),p(1,1,board="b2"),p(1,1,unit="mil")):
            with self.assertRaises(GeometryError):
                geometry_relation(Circle(p(0,0),D(2)),Circle(other,D(2)),EXACT)

    def test_circle_tangent_intersection_containment(self):
        a = Circle(p(0,0),D(2))
        for x, radius, relation in ((4,2,"touching"),(3,2,"intersects"),(5,2,"disjoint"),(0,1,"contains"),(0,2,"intersects"),(1,1,"touching")):
            self.assertEqual(geometry_relation(a,Circle(p(x,0),D(radius)),EXACT).relation,relation)

    def test_circle_internal_tangent_tolerance_is_unknown(self):
        profile = PrecisionProfile(D("0.001"), D("0.01"))
        a = Circle(p(0, 0), D(2))
        for x in ("0.99", "0.995", "1", "1.005", "1.01"):
            b = Circle(p(x, 0), D(1))
            for left, right in ((a, b), (b, a)):
                relation = geometry_relation(left, right, profile)
                self.assertEqual((relation.relation, relation.reason), ("unknown", "tolerance_unresolved"))
        for x, expected in (("0.98", "contains"), ("1.02", "intersects")):
            b = Circle(p(x, 0), D(1))
            for left, right in ((a, b), (b, a)):
                self.assertEqual(geometry_relation(left, right, profile).relation, expected)

    def test_tolerance_is_unknown_not_rule_relaxation(self):
        profile = PrecisionProfile(D("0.001"),D("0.01"))
        a = Circle(p(0,0),D(1))
        for x in ("1.995","2","2.005"):
            relation = geometry_relation(a,Circle(p(x,0),D(1)),profile)
            self.assertEqual((relation.relation,relation.reason),("unknown","tolerance_unresolved"))
        self.assertEqual(geometry_relation(a,Circle(p("2.02",0),D(1)),profile).relation,"disjoint")

    def test_segment_crossing_touch_and_degenerate_point(self):
        a = Segment(p(0,0),p(10,0))
        self.assertEqual(geometry_relation(a,Segment(p(5,-1),p(5,1)),EXACT).relation,"intersects")
        self.assertEqual(geometry_relation(a,Segment(p(10,0),p(12,2)),EXACT).relation,"touching")
        self.assertEqual(geometry_relation(a,Segment(p(5,0),p(5,0)),EXACT).relation,"touching")
        self.assertEqual(geometry_relation(a,Segment(p(5,1),p(5,1)),EXACT).relation,"disjoint")

    def test_tolerance_band_covers_near_polygon_boundaries(self):
        profile = PrecisionProfile(D("0.001"), D("0.1"))
        region = Polygon((p(0,0),p(10,0),p(10,10),p(0,10)))
        near_region = Polygon((p("10.05",0),p(12,0),p(12,2),p("10.05",2)))
        near_segment = Segment(p(-1,"10.05"),p(11,"10.05"))
        self.assertEqual(geometry_relation(region,near_region,profile).relation,"unknown")
        self.assertEqual(geometry_relation(near_segment,region,profile).relation,"unknown")
        far_region = Polygon((p("10.2",0),p(12,0),p(12,2),p("10.2",2)))
        self.assertEqual(geometry_relation(region,far_region,profile).relation,"disjoint")

    def test_segment_circle_and_region(self):
        circle = Circle(p(0,0),D(2))
        crossing = Segment(p(-3,0),p(3,0))
        tangent = Segment(p(-3,2),p(3,2))
        far = Segment(p(-3,3),p(3,3))
        self.assertEqual(geometry_relation(crossing,circle,EXACT).relation,"intersects")
        self.assertEqual(geometry_relation(tangent,circle,EXACT).relation,"touching")
        self.assertEqual(geometry_relation(far,circle,EXACT).relation,"disjoint")
        region = Polygon((p(-2,-2),p(2,-2),p(2,2),p(-2,2)))
        self.assertEqual(geometry_relation(Segment(p(-1,0),p(1,0)),region,EXACT).relation,"contains")
        self.assertEqual(geometry_relation(crossing,region,EXACT).relation,"intersects")

    def test_polygon_hole_and_boundary(self):
        outer = (p(0,0),p(10,0),p(10,10),p(0,10))
        hole = (p(4,4),p(6,4),p(6,6),p(4,6))
        polygon = Polygon(outer,(hole,))
        for point, expected in ((p(1,1),"contains"),(p(5,5),"disjoint"),(p(4,5),"touching"),(p(-1,5),"disjoint")):
            self.assertEqual(point_in_polygon(point,polygon,EXACT).relation,expected)

    def test_polygon_area_subtracts_holes_and_ignores_ring_winding(self):
        outer = (p(0,0),p(10,0),p(10,10),p(0,10))
        hole = (p(4,4),p(6,4),p(6,6),p(4,6))
        self.assertEqual(polygon_area(Polygon(outer,(hole,))),D(96))
        self.assertEqual(polygon_area(Polygon(tuple(reversed(outer)),(tuple(reversed(hole)),))),D(96))

    def test_polygon_area_keeps_decimal_precision_and_rejects_uncertain_points(self):
        exact = Polygon((p("0.1","0.2"),p("0.4","0.2"),p("0.4","0.6"),p("0.1","0.6")))
        self.assertEqual(polygon_area(exact),D("0.12"))
        uncertain = Polygon((p(0,0,error="0.001"),p(1,0),p(1,1),p(0,1)))
        with self.assertRaisesRegex(GeometryError,"coordinate_uncertainty_unresolved"):
            polygon_area(uncertain)

    def test_circle_polygon_containment_overlap_and_hole(self):
        region = Polygon((p(0,0),p(10,0),p(10,10),p(0,10)),((p(4,4),p(6,4),p(6,6),p(4,6)),))
        self.assertEqual(geometry_relation(Circle(p(2,2),D(1)),region,EXACT).relation,"contains")
        self.assertEqual(geometry_relation(Circle(p(5,5),D(0.5)),region,EXACT).relation,"disjoint")
        self.assertEqual(geometry_relation(Circle(p(3.5,5),D(1)),region,EXACT).relation,"intersects")
        self.assertEqual(geometry_relation(Circle(p(3.5,5),D("0.25")),region,EXACT).relation,"contains")
        square = Polygon((p(0,0),p(1,0),p(1,1),p(0,1)))
        self.assertEqual(geometry_relation(Circle(p("0.5","0.5"),D(10)),square,EXACT).relation,"contains")

    def test_capsule_polygon_for_track_clearance_holes_and_tolerance(self):
        solid_region = Polygon((p(0,0),p(10,0),p(10,10),p(0,10)))
        region = Polygon((p(0,0),p(10,0),p(10,10),p(0,10)),
                         ((p(4,4),p(6,4),p(6,6),p(4,6)),))
        inside = Capsule(Segment(p(2,5),p(8,5)),D(1))
        overlapping = Capsule(Segment(p(-2,5),p(2,5)),D(1))
        tangent = Capsule(Segment(p(2,11),p(8,11)),D(1))
        outside = Capsule(Segment(p(2,12),p(8,12)),D(1))
        in_hole = Capsule(Segment(p("4.5",5),p("5.5",5)),D("0.2"))
        across_hole = Capsule(Segment(p("3.5",5),p("4.5",5)),D("0.2"))
        self.assertEqual(geometry_relation(inside,solid_region,EXACT).relation,"contains")
        self.assertEqual(geometry_relation(solid_region,inside,EXACT).relation,"contains")
        self.assertEqual(geometry_relation(overlapping,region,EXACT).relation,"intersects")
        self.assertEqual(geometry_relation(tangent,region,EXACT).relation,"touching")
        self.assertEqual(geometry_relation(outside,region,EXACT).relation,"disjoint")
        self.assertEqual(geometry_relation(in_hole,region,EXACT).relation,"disjoint")
        self.assertEqual(geometry_relation(across_hole,region,EXACT).relation,"intersects")

        profile = PrecisionProfile(D("0.001"),D("0.1"))
        near = Capsule(Segment(p(2,"11.05"),p(8,"11.05")),D(1))
        self.assertEqual(geometry_relation(near,region,profile).reason,"tolerance_unresolved")

        request = {"operation":"relation","context":{"board_id":"example","frame_id":"board","unit":"mm"},
                   "precision":{"quantum":"0.001","tolerance":"0","uncertainty":"0"},
                   "a":{"kind":"capsule","start":["2","5"],"end":["8","5"],"radius":"1"},
                   "b":{"kind":"polygon","outer":[["0","0"],["10","0"],["10","10"],["0","10"]],"holes":[]}}
        self.assertEqual(evaluate_geometry(request)["relation"],"contains")

    def test_capsule_capsule_track_clearance_and_tolerance(self):
        first = Capsule(Segment(p(0, 0), p(4, 0)), D("0.5"))
        separated = Capsule(Segment(p(0, 2), p(4, 2)), D("0.5"))
        crossing = Capsule(Segment(p(2, -2), p(2, 2)), D("0.5"))
        tangent = Capsule(Segment(p(0, 1), p(4, 1)), D("0.5"))
        near = Capsule(Segment(p(0, "1.01"), p(4, "1.01")), D("0.5"))

        self.assertEqual(geometry_relation(first, separated, EXACT).relation, "disjoint")
        self.assertEqual(geometry_relation(first, crossing, EXACT).relation, "intersects")
        self.assertEqual(geometry_relation(first, tangent, EXACT).relation, "touching")
        relation = geometry_relation(first, near, PrecisionProfile(D("0.001"), D("0.02")))
        self.assertEqual((relation.relation, relation.reason), ("unknown", "tolerance_unresolved"))

    def test_segment_capsule_clearance(self):
        capsule = Capsule(Segment(p(0, 0), p(4, 0)), D("0.5"))
        cases = (
            (Segment(p(0, 2), p(4, 2)), EXACT, "disjoint", None),
            (Segment(p(2, -1), p(2, 1)), EXACT, "intersects", None),
            (Segment(p(0, "0.5"), p(4, "0.5")), EXACT, "touching", None),
            (Segment(p(0, "0.51"), p(4, "0.51")), PrecisionProfile(D("0.001"), D("0.02")),
             "unknown", "tolerance_unresolved"),
        )
        for segment, profile, expected, reason in cases:
            with self.subTest(expected=expected):
                forward = geometry_relation(segment, capsule, profile)
                reverse = geometry_relation(capsule, segment, profile)
                self.assertEqual((forward.relation, forward.reason), (expected, reason))
                self.assertEqual((reverse.relation, reverse.reason), (expected, reason))

    def test_polygon_polygon_relation(self):
        a = Polygon((p(0,0),p(4,0),p(4,4),p(0,4)))
        nested = Polygon((p(1,1),p(2,1),p(2,2),p(1,2)))
        touching = Polygon((p(4,1),p(6,1),p(6,3),p(4,3)))
        disjoint = Polygon((p(5,5),p(6,5),p(6,6),p(5,6)))
        self.assertEqual(geometry_relation(a,nested,EXACT).relation,"contains")
        self.assertEqual(geometry_relation(a,touching,EXACT).relation,"intersects")
        self.assertEqual(geometry_relation(a,disjoint,EXACT).relation,"disjoint")

    def test_polygon_covering_another_polygon_hole_is_not_contains(self):
        with_hole = Polygon(
            (p(0,0),p(10,0),p(10,10),p(0,10)),
            ((p(4,4),p(6,4),p(6,6),p(4,6)),),
        )
        covers_hole = Polygon((p(3,3),p(7,3),p(7,7),p(3,7)))
        self.assertEqual(geometry_relation(with_hole,covers_hole,EXACT).relation,"intersects")
        self.assertEqual(geometry_relation(covers_hole,with_hole,EXACT).relation,"intersects")

    def test_near_collinear_decimal_predicates_do_not_round_to_boundary(self):
        # The exact determinant is -1e-60, although each product is around 1e24.
        # A fixed 60-digit Decimal context rounds the determinant to zero.
        maximum = D("1000000000000")
        with localcontext() as ctx:
            ctx.prec = 90
            minus_one_e30 = maximum-D("1e-30")
            minus_two_e30 = maximum-D("2e-30")
        triangle = Polygon((p(0,0),p(maximum,minus_one_e30),p(maximum,maximum)))
        outside = p(minus_one_e30,minus_two_e30)
        self.assertEqual(point_in_polygon(outside,triangle,EXACT).relation,"disjoint")

    def test_polygon_bad_topology_rejected(self):
        for outer, holes in (
            ((p(0,0),p(3,3),p(0,3),p(3,0)),()),
            ((p(0,0),p(10,0),p(10,10),p(0,10)),((p(9,9),p(12,9),p(12,12),p(9,12)),)),
            ((p(0,0),p(1,1),p(2,2)),()),
        ):
            with self.assertRaises(GeometryError):
                Polygon(outer,holes)

    def test_aabb_candidates_are_not_collisions(self):
        # Two diagonal lines have overlapping boxes but no intersection.
        a = Segment(p(0,0),p(2,2))
        b = Segment(p(0,1),p("0.5","1.5"))
        self.assertEqual(geometry_relation(bounds(a),bounds(b),EXACT).relation,"intersects")
        self.assertEqual(geometry_relation(a,b,EXACT).relation,"disjoint")
        polygon = Polygon((p(0,0),p(3,0),p(3,3),p(0,3)))
        self.assertEqual(geometry_relation(Arc(p(0,0),D(1),D(0),D(90)),Circle(p(1,1),D(1)),EXACT).reason,
                         "narrow_phase_unsupported")

    def test_track_via_layers_and_capsule(self):
        track = LayerShape(Capsule(Segment(p(0,0),p(10,0)),D("0.5")),frozenset({"top"}))
        via = LayerShape(Circle(p(5,1),D("0.5")),frozenset({"top","bottom"}))
        self.assertEqual(geometry_relation(track,via,EXACT).relation,"touching")
        bottom = LayerShape(via.shape,frozenset({"bottom"}))
        self.assertEqual(geometry_relation(track,bottom,EXACT).reason,"different_physical_layers")

    def test_rotated_rectangle_and_arc_conservative_bounds(self):
        rectangle = rotated_rectangle(p(0,0),D(4),D(2),D(90))
        box = bounds(rectangle)
        self.assertEqual((box.lower.x,box.lower.y,box.upper.x,box.upper.y),(-D(1),-D(2),D(1),D(2)))
        arc = Arc(p(0,0),D(2),D(0),D(90),D(1))
        self.assertEqual(bounds(arc).lower.x,D("-2.5"))
        self.assertEqual(geometry_relation(arc,Circle(p(0,0),D(1)),EXACT).relation,"unknown")

    def test_kernel_json_contract(self):
        request = {"operation":"relation","context":{"board_id":"example","frame_id":"board","unit":"mm"},
                   "precision":{"quantum":"0.001","tolerance":"0","uncertainty":"0"},
                   "a":{"kind":"circle","center":["0","0"],"radius":"1"},
                   "b":{"kind":"circle","center":["2","0"],"radius":"1"}}
        result = evaluate_geometry(request)
        self.assertEqual(result["relation"],"touching")
        self.assertEqual(result["scope"],"geometry_only_not_drc")
        json.dumps(result,allow_nan=False)
        for change in ({"extra":1},{"operation":"shell.exec"}):
            invalid = copy.deepcopy(request)
            invalid.update(change)
            with self.assertRaises(GeometryError):
                evaluate_geometry(invalid)
        request["a"]["radius"] = 1.0
        with self.assertRaises(GeometryError):
            evaluate_geometry(request)

    def test_kernel_polygon_area_request(self):
        request = {
            "operation": "area",
            "context": {"board_id": "example", "frame_id": "board", "unit": "mm"},
            "polygon": {
                "kind": "polygon",
                "outer": [["0", "0"], ["10", "0"], ["10", "10"], ["0", "10"]],
                "holes": [[["4", "4"], ["6", "4"], ["6", "6"], ["4", "6"]]],
            },
        }
        result = evaluate_geometry(request)
        self.assertEqual(result, {
            "area": "96", "area_unit": "mm^2", "algorithm": "decimal-basic-geometry/1",
            "scope": "geometry_only_not_drc",
        })
        mil_request = {**request, "context": {**request["context"], "unit": "mil"}}
        self.assertEqual(evaluate_geometry(mil_request)["area_unit"], "mil^2")

        invalid = {**request, "polygon": {**request["polygon"], "kind": "circle"}}
        with self.assertRaisesRegex(GeometryError, "polygon_kind_required"):
            evaluate_geometry(invalid)
        invalid_hole = {**request, "polygon": {**request["polygon"], "holes": [[["12", "12"], ["13", "12"], ["13", "13"]]]}}
        with self.assertRaisesRegex(GeometryError, "polygon_hole_invalid"):
            evaluate_geometry(invalid_hole)

    def test_kernel_json_shape_coverage_for_arc_capsule_and_layers(self):
        base = {"operation":"relation","context":{"board_id":"example","frame_id":"board","unit":"mm"},
                "precision":{"quantum":"0.001","tolerance":"0","uncertainty":"0"}}
        arc = {"kind":"arc","center":["0","0"],"radius":"1","start_degrees":"0",
               "sweep_degrees":"90","width":"0"}
        capsule = {"kind":"capsule","start":["0","0"],"end":["2","0"],"radius":"0.5"}
        circle = {"kind":"circle","center":["1","1"],"radius":"0.5"}
        track = {"kind":"layer_shape","layers":["top"],"shape":capsule}
        via = {"kind":"layer_shape","layers":["bottom"],"shape":circle}
        self.assertEqual(evaluate_geometry({**base,"a":arc,"b":circle})["relation"],"unknown")
        self.assertEqual(evaluate_geometry({**base,"a":track,"b":via})["reason"],"different_physical_layers")
        self.assertEqual(evaluate_geometry({**base,"a":capsule,"b":circle})["relation"],"touching")
        with self.assertRaisesRegex(GeometryError,"shape_invalid"):
            evaluate_geometry({**base,"a":{"kind":"layer_shape","layers":["top"],"shape":track},"b":circle})


if __name__ == "__main__":
    unittest.main()
