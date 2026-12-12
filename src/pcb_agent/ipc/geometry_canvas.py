"""Screen-only geometry projection; never supplies engineering decisions."""
from __future__ import annotations

from decimal import Decimal, localcontext

from pcb_agent.core.geometry import GeometryError, number


def geometry_canvas_scene(payload: dict, width: int = 640, height: int = 260) -> dict:
    """Fit supported input shapes into a Tk canvas with one common scale."""
    try:
        if not isinstance(payload, dict) or payload.get("operation") not in ("relation", "area", "point_distance"):
            raise ValueError("geometry_input_unavailable")
        shapes = []
        if payload["operation"] == "point_distance":
            points = payload.get("points")
            if not isinstance(points, list) or len(points) != 2:
                raise ValueError("two_points_required")
            inputs = (
                ("a-b", {"kind": "segment", "start": points[0], "end": points[1]}),
                ("a", {"kind": "point", "point": points[0]}),
                ("b", {"kind": "point", "point": points[1]}),
            )
        else:
            labels = ("polygon",) if payload["operation"] == "area" else ("a", "b")
            inputs = tuple((label, payload.get(label)) for label in labels)
        for label, shape in inputs:
            if not isinstance(shape, dict):
                raise ValueError("shape_unknown")
            kind = shape.get("kind")

            def point(value):
                if not isinstance(value, list) or len(value) != 2:
                    raise ValueError("point_invalid")
                return number(value[0]), number(value[1])

            if kind == "point":
                x, y = point(shape.get("point"))
                bounds = (x, y, x, y)
                coordinates = (x, y)
            elif kind == "polygon":
                outer, holes = shape.get("outer"), shape.get("holes")
                if not isinstance(outer, list) or not isinstance(holes, list) or len(holes) > 32:
                    raise ValueError("polygon_size_invalid")
                rings = [outer, *holes]
                if any(not isinstance(ring, list) or not 3 <= len(ring) <= 1024 for ring in rings):
                    raise ValueError("polygon_size_invalid")
                coordinates = tuple(tuple(point(value) for value in ring) for ring in rings)
                points = [value for ring in coordinates for value in ring]
                xs, ys = zip(*points)
                bounds = (min(xs), min(ys), max(xs), max(ys))
            elif kind == "circle":
                x, y = point(shape.get("center"))
                radius = number(shape.get("radius"))
                if radius <= 0:
                    raise ValueError("radius_invalid")
                bounds = (x - radius, y - radius, x + radius, y + radius)
                coordinates = bounds
            elif kind == "aabb":
                x1, y1 = point(shape.get("lower"))
                x2, y2 = point(shape.get("upper"))
                if x1 > x2 or y1 > y2:
                    raise ValueError("bounds_invalid")
                bounds = coordinates = (x1, y1, x2, y2)
            elif kind == "segment":
                x1, y1 = point(shape.get("start"))
                x2, y2 = point(shape.get("end"))
                bounds = (min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2))
                coordinates = (x1, y1, x2, y2)
            else:
                raise ValueError("shape_preview_unsupported")
            shapes.append({"label": label.upper(), "kind": kind,
                           "bounds": bounds, "coordinates": coordinates})
        with localcontext() as context:
            context.prec = 192
            min_x = min(shape["bounds"][0] for shape in shapes)
            min_y = min(shape["bounds"][1] for shape in shapes)
            max_x = max(shape["bounds"][2] for shape in shapes)
            max_y = max(shape["bounds"][3] for shape in shapes)
            span_x, span_y = max_x - min_x, max_y - min_y
            scale = min(Decimal(max(width - 48, 1)) / (span_x or 1),
                        Decimal(max(height - 48, 1)) / (span_y or 1))
            center_x, center_y = (max_x + min_x) / 2, (max_y + min_y) / 2

            def project(x, y):
                return (width / 2 + float((x - center_x) * scale),
                        height / 2 - float((y - center_y) * scale))

            items = []
            for shape in shapes:
                if shape["kind"] == "point":
                    items.append({"label": shape["label"], "kind": "point",
                                  "coordinates": project(*shape["coordinates"])})
                    continue
                if shape["kind"] == "polygon":
                    items.append({"label": shape["label"], "kind": "polygon",
                                  "rings": [tuple(value for point in ring for value in project(*point))
                                            for ring in shape["coordinates"]]})
                    continue
                x1, y1, x2, y2 = shape["coordinates"]
                start, end = project(x1, y1), project(x2, y2)
                coordinates = (*start, *end) if shape["kind"] == "segment" else (
                    min(start[0], end[0]), min(start[1], end[1]),
                    max(start[0], end[0]), max(start[1], end[1]),
                )
                items.append({"label": shape["label"], "kind": shape["kind"],
                              "coordinates": coordinates})
            return {"status": "preview", "items": items}
    except (GeometryError, ValueError) as error:
        return {"status": "unknown", "reason": str(error), "items": []}
