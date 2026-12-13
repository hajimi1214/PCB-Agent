const observed = value => ({ status: 'observed', value, reason: null });
const unknown = reason => ({ status: 'unknown', value: null, reason });

export function captureSnapshot(kind = 'pcb', overrides = {}) {
  const isSchematic = kind === 'schematic';
  const currentDocument = {
    status: 'observed',
    value: { uuid: isSchematic ? 'schematic-page-1' : 'pcb-document-1', documentType: isSchematic ? 1 : 3, parentProjectUuid: 'project-1' },
  };
  const component = {
    primitiveId: observed('component-1'), designator: observed('U1'), name: observed('Example'),
    uniqueId: unknown('library_identity_not_read'), x: observed(100), y: observed(200),
    rotation: observed(90), mirror: unknown('mirror_not_read'), layer: observed(1),
    primitiveLock: observed(true), componentType: unknown('type_not_read'),
    manufacturer: observed('Example Manufacturer'), manufacturerId: observed('M-001'),
    supplier: observed('JLC'), supplierId: observed('C-001'), otherProperty: observed({ Value: 'Example Part' }),
  };
  const pin = {
    componentPrimitiveId: observed('component-1'), primitiveId: observed('pin-1'), number: observed('1'),
    name: observed('VCC'), noConnect: observed(false), net: isSchematic ? observed('VCC') : unknown('pin_net_not_read'),
  };
  const pad = {
    primitiveId: observed('pad-1'), parentComponentPrimitiveId: observed('component-1'),
    componentPrimitiveId: observed('component-1'), number: observed('1'), net: observed('GND'),
    layer: observed(1), x: observed(10), y: observed(20), rotation: observed(0),
    shape: observed(['RECT', 10, 8, 50]), hole: unknown('hole_not_decoded'),
    padType: observed(1), holeOffsetX: observed('1.25'), holeOffsetY: observed('-0.5'),
    primitiveLock: observed(true),
    holeRotation: observed(90), metallization: observed(true),
  };
  const statistics = isSchematic ? {
    components: observed({ count: 1, scope: 'current_schematic_page' }),
    logicalPins: observed({ count: 1, scope: 'current_schematic_page' }),
    physicalPads: unknown('not_applicable_without_pcb_document'),
    nets: observed({ count: 1, scope: 'current_schematic_page' }), explicitNoConnects: observed({ count: 0, scope: 'current_schematic_page' }),
    copperLayers: unknown('not_applicable_without_pcb_document'),
    trackPrimitives: unknown('not_applicable_without_pcb_document'),
    vias: unknown('not_applicable_without_pcb_document'),
    boardOutlines: unknown('not_applicable_without_pcb_document'),
    copperPours: unknown('not_applicable_without_pcb_document'),
    constraintRegions: unknown('not_applicable_without_pcb_document'),
  } : {
    components: observed({ count: 1, scope: 'current_pcb_document' }),
    logicalPins: unknown('pin_to_pad_mapping_not_provided'),
    physicalPads: observed({ count: 1, scope: 'current_pcb_document' }),
    nets: observed({ count: 1, scope: 'current_pcb_document' }),
    copperLayers: observed({ count: 3, scope: 'current_pcb_document' }),
    trackPrimitives: observed({ count: 2, scope: 'current_pcb_document' }),
    vias: observed({ count: 1, scope: 'current_pcb_document' }),
    boardOutlines: observed({ count: 1, scope: 'current_pcb_document' }),
    copperPours: observed({ count: 1, scope: 'current_pcb_document' }),
    constraintRegions: observed({ count: 1, scope: 'current_pcb_document' }),
    explicitNoConnects: unknown('schematic_pages_not_read'),
  };
  const snapshot = {
    status: 'observed',
    project: { status: 'observed', value: { uuid: 'project-1', friendlyName: 'Fixture project', name: 'fixture' } },
    currentDocument,
    board: { status: 'observed', value: {
      name: observed('Board 1'), parentProjectUuid: observed('project-1'),
      schematicUuid: observed('schematic-document-1'), pcbUuid: observed('pcb-document-1'),
      identity: observed('project-1/schematic-document-1/pcb-document-1'),
    } },
    statistics,
    details: {
      components: [component], pins: isSchematic ? [pin] : [],
      pads: isSchematic ? [] : [pad], nets: isSchematic
        ? [{ name: observed('WIRE_ONLY'), wireCount: observed(2) }]
        : [{ name: observed('GND'), length: unknown('length_not_read') }],
      layers: isSchematic ? [] : [
        { id: observed(1), name: observed('Top'), type: observed('SIGNAL'), layerStatus: observed(1) },
        { id: observed(3), name: observed('Inner1'), type: observed('PLANE'), layerStatus: observed(2) },
        { id: observed(4), name: observed('Inner2'), type: observed('PLANE'), layerStatus: observed(0) },
        { id: observed(2), name: observed('Bottom'), type: observed('SIGNAL'), layerStatus: observed(1) },
      ],
      copperPrimitives: isSchematic ? [] : [
        { kind: 'line', primitiveId: observed('line-1'), net: observed('GND'), layer: observed(1),
          startX: observed(10), startY: observed(20), endX: observed(30), endY: observed(40),
          lineWidth: observed(6), primitiveLock: observed(false) },
        { kind: 'arc', primitiveId: observed('arc-1'), net: observed('CLK'), layer: observed(2),
          startX: observed(50), startY: observed(60), endX: observed(70), endY: observed(80), lineWidth: observed(8), arcAngle: observed(45) },
        { kind: 'via', primitiveId: observed('via-1'), net: observed('GND'), layer: unknown('via_layer_span_not_exposed_by_current_api'),
          x: observed(90), y: observed(100), holeDiameter: observed(20), diameter: observed(40) },
        { kind: 'board_outline', primitiveId: observed('outline-1'), net: unknown('net_not_observed'), layer: observed(11),
          lineWidth: observed(5), polygonSource: observed(['R', 100, 200, 300, 400, 0, 0]) },
        { kind: 'copper_pour', primitiveId: observed('pour-1'), net: observed('GND'), layer: observed(1), lineWidth: observed(6),
          pourFillMethod: observed(2), pourName: observed('GND plane'),
          complexPolygonSource: observed(['M', 10, 20, 30, 40]) },
      ],
      constraintRegions: isSchematic ? [] : [{
        primitiveId: observed('region-1'), ruleType: observed([2, 5]), layer: observed(1),
        regionName: unknown('api_value_undefined:getState_RegionName'), lineWidth: unknown('api_value_undefined:getState_LineWidth'),
        primitiveLock: observed(false), polygonSource: observed(['R', 100, 200, 300, 400, 0, 0]),
      }],
    },
    diagnostics: [],
  };
  return { ...snapshot, ...overrides };
}
