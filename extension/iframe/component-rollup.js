function observedIdentity(fact) {
  return fact?.status === 'observed' && typeof fact.value === 'string' && fact.value.trim().length > 0
    ? fact.value : null;
}

function observedName(fact) {
  return fact?.status === 'observed' && typeof fact.value === 'string' && fact.value.trim().length > 0
    ? fact.value : null;
}

function identityReason(fact, field) {
  if (fact?.status !== 'observed') return `${field}_${fact?.reason || 'unknown'}`;
  return typeof fact.value === 'string' && fact.value.trim().length > 0
    ? null : `${field}_empty_or_invalid`;
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function addName(names, fact) {
  const name = observedName(fact);
  if (name !== null) names.add(name);
}

/** Summarize captured component quantities using only observed library identities. */
export function buildComponentRollup(snapshot) {
  const document = snapshot?.currentDocument;
  const documentType = document?.status === 'observed' ? document.value?.documentType : null;
  const scope = documentType === 1 ? 'current_schematic_page'
    : documentType === 3 ? 'current_pcb_document' : 'unknown_current_document';
  const coverage = snapshot?.statistics?.components;
  const coverageStatus = typeof coverage?.status === 'string' ? coverage.status : 'unknown';
  const coverageReason = typeof coverage?.reason === 'string' ? coverage.reason : null;
  const components = Array.isArray(snapshot?.details?.components) ? snapshot.details.components : null;
  const groupsByIdentity = new Map();
  const unclassified = [];

  for (const [componentIndex, component] of (components || []).entries()) {
    const deviceLibraryUuid = observedIdentity(component?.libraryComponentLibraryUuid);
    const deviceUuid = observedIdentity(component?.libraryComponentUuid);
    const footprintLibraryUuid = observedIdentity(component?.footprintLibraryUuid);
    const footprintUuid = observedIdentity(component?.footprintUuid);
    const reasons = [
      identityReason(component?.libraryComponentLibraryUuid, 'device_library_uuid'),
      identityReason(component?.libraryComponentUuid, 'device_uuid'),
      identityReason(component?.footprintLibraryUuid, 'footprint_library_uuid'),
      identityReason(component?.footprintUuid, 'footprint_uuid'),
    ].filter(Boolean);

    if (reasons.length) {
      const reference = observedName(component?.designator);
      unclassified.push({
        componentIndex,
        ...(reference === null ? {} : { reference }),
        reasons,
      });
      continue;
    }

    const identity = JSON.stringify([deviceLibraryUuid, deviceUuid, footprintLibraryUuid, footprintUuid]);
    let group = groupsByIdentity.get(identity);
    if (!group) {
      group = {
        device: { libraryUuid: deviceLibraryUuid, uuid: deviceUuid, names: new Set() },
        footprint: { libraryUuid: footprintLibraryUuid, uuid: footprintUuid, names: new Set() },
        quantity: 0,
        references: [],
        unknownReferenceCount: 0,
      };
      groupsByIdentity.set(identity, group);
    }
    group.quantity += 1;
    addName(group.device.names, component?.libraryComponentName);
    addName(group.footprint.names, component?.footprintName);
    const reference = observedName(component?.designator);
    if (reference === null) group.unknownReferenceCount += 1;
    else group.references.push(reference);
  }

  const groups = [...groupsByIdentity.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([, group]) => {
      const deviceNames = [...group.device.names].sort(compareText);
      const footprintNames = [...group.footprint.names].sort(compareText);
      return {
        device: {
          libraryUuid: group.device.libraryUuid,
          uuid: group.device.uuid,
          names: deviceNames,
          name: deviceNames.length === 1 ? deviceNames[0] : null,
        },
        footprint: {
          libraryUuid: group.footprint.libraryUuid,
          uuid: group.footprint.uuid,
          names: footprintNames,
          name: footprintNames.length === 1 ? footprintNames[0] : null,
        },
        quantity: group.quantity,
        references: group.references,
        unknownReferenceCount: group.unknownReferenceCount,
      };
    });

  return {
    scope,
    coverageStatus,
    coverageReason,
    capturedCount: components === null ? null : components.length,
    reportedCount: coverageStatus === 'observed' && Number.isSafeInteger(coverage?.value?.count) && coverage.value.count >= 0
      ? coverage.value.count : null,
    groups,
    unclassifiedCount: unclassified.length,
    unclassified,
  };
}
