import assert from 'node:assert/strict';
import test from 'node:test';
import { bindIsolatedCopyToTarget, createIsolatedLocalCopy, isTrustedIsolatedCopyBinding,
  requestEdaConfirmation } from './isolated-copy.js';

function apiFixture({ online = false, halfOffline = false, projectOpen = false, targetExists = false, importFailure = false,
  sourcePath = 'C:/source/board.epro2', targetParent = 'D:/isolated-copies', boards = [{
    parentProjectUuid: 'local-project', pcb: { uuid: 'pcb-document' }, schematic: { uuid: 'sch-document' },
  }] } = {}) {
  let openedProject = projectOpen ? { uuid: 'source-project' } : undefined;
  let importCalls = 0;
  const selectedFile = {
    size: 11,
    arrayBuffer: async () => new TextEncoder().encode('pcb-archive').buffer,
  };
  const api = {
    sys_Environment: {
      isClient: () => true,
      isJLCEDAProEdition: () => true,
      isOnlineMode: () => online,
      isHalfOfflineMode: () => halfOffline,
      isOfflineMode: () => !online && !halfOffline,
    },
    dmt_Project: {
      getCurrentProjectInfo: async () => openedProject,
      openProject: async projectUuid => { openedProject = { uuid: projectUuid }; return true; },
      waitForReady: async () => true,
    },
    dmt_Board: { getAllBoardsInfo: async () => boards },
    sys_FileSystem: {
      openReadFilePathDialog: async () => sourcePath,
      openReadFolderPathDialog: async () => targetParent,
      readFileFromFileSystem: async () => selectedFile,
      existsPathInFileSystem: async () => targetExists,
    },
    sys_FileManager: {
      importProjectByProjectFile: async (file, fileType, options, target) => {
        importCalls += 1;
        assert.equal(file, selectedFile);
        assert.equal(fileType, 'JLCEDA Pro');
        assert.deepEqual(target, { operation: 'Offline Client Local Path',
          folderPath: target.folderPath, fileFormat: 'eprj3' });
        if (importFailure) throw new Error('post-dispatch error');
        return { uuid: 'local-project' };
      },
    },
  };
  return { api, getImportCalls: () => importCalls };
}

test('imports a user-selected archive only into a new local offline project', async () => {
  const fixture = apiFixture();
  let confirmation = null;
  const copy = await createIsolatedLocalCopy({
    api: fixture.api,
    confirm: async details => { confirmation = details; return true; },
  });
  assert.equal(copy.status, 'local_copy_ready');
  assert.equal(copy.project_uuid, 'local-project');
  assert.equal(copy.board_count, 1);
  assert.equal(fixture.getImportCalls(), 1);
  assert.equal(confirmation.local_only, true);
  assert.equal(confirmation.archive_name, 'board.epro2');
  const target = {
    target_sha256: 'a'.repeat(64),
    project: { native_id: 'local-project' },
    board: { native_id: 'board-1' },
    documents: [{ kind: 'pcb', native_id: 'pcb-document', capture_sha256: 'b'.repeat(64) }],
  };
  const binding = bindIsolatedCopyToTarget(copy, target);
  assert.equal(isTrustedIsolatedCopyBinding(binding), true);
  assert.equal(bindIsolatedCopyToTarget(copy, { ...target,
    project: { native_id: 'source-project' } }), null);
});

test('rejects online mode, an open target project, existing destinations, and cancelled confirmation', async t => {
  await t.test('online mode', async () => {
    const fixture = apiFixture({ online: true });
    await assert.rejects(createIsolatedLocalCopy({ api: fixture.api, confirm: async () => true }),
      error => error.code === 'isolated_copy_requires_offline_mode');
    assert.equal(fixture.getImportCalls(), 0);
  });
  await t.test('half-offline mode', async () => {
    const fixture = apiFixture({ halfOffline: true });
    await assert.rejects(createIsolatedLocalCopy({ api: fixture.api, confirm: async () => true }),
      error => error.code === 'isolated_copy_requires_offline_mode');
    assert.equal(fixture.getImportCalls(), 0);
  });
  await t.test('open project', async () => {
    const fixture = apiFixture({ projectOpen: true });
    await assert.rejects(createIsolatedLocalCopy({ api: fixture.api, confirm: async () => true }),
      error => error.code === 'isolated_copy_requires_blank_session');
  });
  await t.test('existing destination', async () => {
    const fixture = apiFixture({ targetExists: true });
    await assert.rejects(createIsolatedLocalCopy({ api: fixture.api, confirm: async () => true }),
      error => error.code === 'isolated_copy_target_already_exists');
    assert.equal(fixture.getImportCalls(), 0);
  });
  await t.test('cancelled confirmation', async () => {
    const fixture = apiFixture();
    await assert.rejects(createIsolatedLocalCopy({ api: fixture.api, confirm: async () => false }),
      error => error.code === 'isolated_copy_cancelled');
    assert.equal(fixture.getImportCalls(), 0);
  });
});

test('does not retry an import with an unknown post-dispatch result', async () => {
  const fixture = apiFixture({ importFailure: true });
  await assert.rejects(createIsolatedLocalCopy({ api: fixture.api, confirm: async () => true }), error => {
    assert.equal(error.code, 'isolated_copy_import_outcome_unknown');
    assert.equal(error.project_may_exist, true);
    assert.equal(error.retry_allowed, false);
    assert.match(error.destination_name, /^pcb-agent-isolated-[0-9a-f]{16}$/);
    return true;
  });
  assert.equal(fixture.getImportCalls(), 1);
});

test('accepts a same-project PCB without requiring a schematic on every board', async () => {
  const fixture = apiFixture({ boards: [
    { parentProjectUuid: 'local-project', schematic: { uuid: 'sch-only' } },
    { parentProjectUuid: 'local-project', pcb: { uuid: 'pcb-document' }, schematic: { uuid: 'sch-document' } },
  ] });
  const copy = await createIsolatedLocalCopy({ api: fixture.api, confirm: async () => true });
  assert.equal(copy.status, 'local_copy_ready');
  assert.equal(copy.board_count, 2);
});

test('does not bind a project without any Board with linked schematic and PCB documents', async () => {
  const fixture = apiFixture({ boards: [
    { parentProjectUuid: 'local-project', schematic: { uuid: 'sch-only' } },
    { parentProjectUuid: 'local-project', pcb: { uuid: 'pcb-only' } },
  ] });
  await assert.rejects(createIsolatedLocalCopy({ api: fixture.api, confirm: async () => true }), error => {
    assert.equal(error.code, 'isolated_copy_project_tree_incomplete');
    assert.equal(error.retry_allowed, false);
    return true;
  });
  assert.equal(fixture.getImportCalls(), 1);
});

test('rejects UNC source and destination paths before importing', async t => {
  await t.test('source archive on a network share', async () => {
    const fixture = apiFixture({ sourcePath: '\\\\server\\share\\board.epro2' });
    await assert.rejects(createIsolatedLocalCopy({ api: fixture.api, confirm: async () => true }),
      error => error.code === 'isolated_copy_source_path_invalid');
    assert.equal(fixture.getImportCalls(), 0);
  });
  await t.test('destination on a network share', async () => {
    const fixture = apiFixture({ targetParent: '\\\\server\\share' });
    await assert.rejects(createIsolatedLocalCopy({ api: fixture.api, confirm: async () => true }),
      error => error.code === 'isolated_copy_target_path_invalid');
    assert.equal(fixture.getImportCalls(), 0);
  });
});

test('uses the EDA native confirmation callback and treats cancellation as refusal', async t => {
  await t.test('resolves the confirmed choice', async () => {
    let argumentsSeen;
    const api = { sys_Dialog: { showConfirmationMessage(...args) {
      argumentsSeen = args.slice(0, 4);
      args[4](true);
    } } };
    const confirmed = await requestEdaConfirmation({ api, message: 'write?', title: 'confirm',
      confirmLabel: 'write', cancelLabel: 'cancel' });
    assert.equal(confirmed, true);
    assert.deepEqual(argumentsSeen, ['write?', 'confirm', 'write', 'cancel']);
  });
  await t.test('resolves cancellation as false', async () => {
    const api = { sys_Dialog: { showConfirmationMessage: (...args) => args[4](false) } };
    assert.equal(await requestEdaConfirmation({ api, message: 'write?', title: 'confirm',
      confirmLabel: 'write', cancelLabel: 'cancel' }), false);
  });
  await t.test('fails closed if the native dialog cannot be called', async () => {
    await assert.rejects(requestEdaConfirmation({ api: {}, message: 'write?', title: 'confirm',
      confirmLabel: 'write', cancelLabel: 'cancel' }),
    error => error.code === 'isolated_copy_confirmation_unavailable');
  });
});
