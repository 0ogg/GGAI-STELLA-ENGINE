/* Opt-in diagnostics. Run only in the approved t vault's synthetic sessions.
 * Not part of the product bundle. Faults are injected, not real provider outages.
 */
module.exports = async function run(app, engine, checkpoint) {
  const root = 'GGAI/SCENARIOS/런타임 20단계 검증 전용/SESSIONS/';
  const cases = [
    ['novel', root + '런타임 20단계 검증 전용 261012/session.json', 'b9491e68-fc96-4e26-bb9a-b0f53574dc7d'],
    ['chat', root + '런타임 20단계 검증 전용 261012-2/session.json', 'a4c38d74-f3de-4d96-b1a9-bb9326aed1f2'],
  ];
  const assert = (v, s) => { if (!v) throw Error(s); };
  assert(app.vault.getName() === 't', 'test vault only');
  const report = { checks: [], status: 'running', mechanism: 'real views/store; scoped injected transport and vault.modify failures' };
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const passed = (name, details) => { report.checks.push({ name, ...details }); checkpoint(report); };
  const viewFor = file => {
    const found = [];
    app.workspace.iterateAllLeaves(l => { if (l.view.getSessionFile?.() === file && l.view.contentEl.getBoundingClientRect().width > 100) found.push(l.view); });
    assert(found.length === 1, 'one visible native view required'); return found[0];
  };
  try {
    for (const [mode, file, id] of cases) {
      await engine.flushSessionEdits(file, { convert: false });
      const c = await engine.connectSessionView(file);
      assert(c.snapshot().session.meta.id === id, 'synthetic ID mismatch');
      const original = c.document(), originalTr = await c.translations();
      try {
        assert((await c.translate(originalTr.version, { operations: [{ type: 'display', mode: 'source' }] })).ok, 'source display');
        await engine.openStellaSession(file); await pause(400);
        const v = viewFor(file), session = v.session;
        const nodes = JSON.stringify(session.nodes);
        // A real streamed partial output is settled by the native generation path.
        const ai = v.ai, resolve = engine.resolveActiveSettings;
        const chatProfile = engine.ai.listGenerationProfiles().find(p => p.kind === 'chat');
        assert(chatProfile, 'registered chat profile required');
        let reached = false, timeout;
        const lease = engine.store.acquireSessionWork(session);
        assert(lease, 'work lease');
        try {
          engine.resolveActiveSettings = async function(target, ...args) {
            const settings = await resolve.call(this, target, ...args);
            return target === file ? { ...settings, modelProfileId: chatProfile.id, trimIncomplete: false } : settings;
          };
          v.ai = new Proxy(ai, { get(target, key) {
            if (key === 'generate') return async () => { throw Error('unexpected text transport'); };
            if (key === 'chatStream') return async function* (request) {
              reached = true;
              yield { type: 'text-delta', delta: '\n검증용 부분 응답은 취소 뒤에도 보존됩니다.' };
              await new Promise((_, reject) => {
                const stop = () => reject(Object.assign(Error('controlled cancellation'), { code: 'cancelled' }));
                if (request.signal.aborted) return stop();
                request.signal.addEventListener('abort', stop, { once: true });
                timeout = setTimeout(() => v.generation.abort.abort(), 150);
              });
            };
            const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
          } });
          if (mode === 'novel') await v.runGeneration(original.leafId, 'ai-continue', lease);
          else await v.runGeneration(original.leafId, 'ai-continue', undefined, lease);
        } finally { clearTimeout(timeout); v.ai = ai; engine.resolveActiveSettings = resolve; lease.release(); }
        assert(reached, 'stream not reached');
        assert(c.document().text.includes('검증용 부분 응답은 취소 뒤에도 보존됩니다.'), 'partial output lost');
        const saved = JSON.parse(await app.vault.adapter.read(file));
        assert(saved.meta.activeLeafId === c.document().leafId && !!saved.nodes[c.document().leafId], 'partial result not persisted');
        assert(Object.entries(JSON.parse(nodes)).every(([key, value]) => JSON.stringify(session.nodes[key]) === JSON.stringify(value)), 'old node changed');
        assert(!v.generation && !v.preparing, 'generation UI still busy');
        const next = engine.store.acquireSessionWork(session); assert(next, 'lock not released'); next.release();
        passed(mode + '-partial-cancel', { saved: true, oldNodesPreserved: true, uiReleased: true });
        assert((await c.navigate({ action: 'select', expectedLeafId: c.document().leafId, nodeId: original.leafId })).ok, 'restore branch');
        await pause(300);
        // Fail only this synthetic file at the real Obsidian write boundary.
        const beforeDisk = await app.vault.adapter.read(file), modify = app.vault.modify;
        const d = c.document(), editId = crypto.randomUUID(); let hit = 0, failed;
        try {
          app.vault.modify = async function(target, ...args) {
            if (target.path === file) { hit++; throw Error('STELLA_CONTROLLED_DISK_FAILURE'); }
            return modify.call(this, target, ...args);
          };
          failed = await c.edit({ id: editId, createdAt: Date.now(), kind: 'user-edit', expectedLeafId: d.leafId,
            expectedText: d.text, patches: [{ op: 'append', spans: [{ author: 'user', text: '\n[저장 실패 재시도 검증]' }] }] });
          assert(hit > 0 && !failed.ok && failed.applied && !failed.persisted, 'write failure contract');
          assert(c.state().persistence === 'failed', 'failed state missing');
          assert(await app.vault.adapter.read(file) === beforeDisk, 'failed write changed disk');
          assert(c.document().text.endsWith('[저장 실패 재시도 검증]'), 'unsaved text lost');
        } finally { app.vault.modify = modify; }
        assert((await c.save()).ok && c.state().persistence === 'saved', 'retry failed');
        assert(JSON.parse(await app.vault.adapter.read(file)).meta.activeLeafId === editId, 'retry not on disk');
        passed(mode + '-disk-failure-retry', { rejectedWrites: hit, memoryRetained: true, diskUnchangedOnFailure: true, retryPersisted: true });
        assert((await c.navigate({ action: 'select', expectedLeafId: c.document().leafId, nodeId: original.leafId })).ok, 'restore retry branch');
        await pause(300);
        // Exercise the actual conversion service's cancellation classification and view cleanup.
        const tr = await c.translations(); assert(!tr.document.pendingDraft, 'existing draft: refuse to replace');
        const draft = '취소 시 보존할 검증 초고입니다.';
        assert((await c.translate(tr.version, { operations: [{ type: 'draft', expectedDraft: '', draft }] })).ok, 'draft setup');
        const source = c.document(), beforeTr = await c.translations(), beforeNodes = JSON.stringify(session.nodes);
        const callModel = engine.bidirectional.callModel; let calls = 0, result;
        const notices = new Set(document.querySelectorAll('.notice'));
        try {
          engine.bidirectional.callModel = async () => { calls++; throw Object.assign(Error('controlled conversion cancel'), { code: 'cancelled' }); };
          const ops = mode === 'novel' ? [{ from: source.length, to: source.length, ko: draft }]
            : [{ from: 0, to: Math.min(5, source.length), expect: source.text.slice(0, 5), ko: draft }];
          result = mode === 'novel' ? await v.performPendingConvert(ops, [], draft) : await v.performBidiReflect(ops);
        } finally { engine.bidirectional.callModel = callModel; }
        assert(calls === 1 && result === false, 'conversion cancel not classified');
        assert(c.document().text === source.text && JSON.stringify(session.nodes) === beforeNodes, 'cancel changed source');
        assert((await c.translations()).version === beforeTr.version, 'cancel consumed draft or translations');
        assert(!v.inFlightTailPrefix && !(v.lockedBlockEls?.length), 'conversion UI lock remained');
        passed(mode + '-bidirectional-cancel', { sourcePreserved: true, translationsAndDraftPreserved: true,
          notices: [...document.querySelectorAll('.notice')].filter(n => !notices.has(n)).map(n => n.textContent) });
      } finally {
        const now = c.document();
        if (now.leafId !== original.leafId) assert((await c.navigate({ action: 'select', expectedLeafId: now.leafId, nodeId: original.leafId })).ok, 'final branch restore');
        const tr = await c.translations();
        assert((await c.translate(tr.version, { operations: [
          { type: 'draft', expectedDraft: tr.document.pendingDraft ?? '', draft: originalTr.document.pendingDraft ?? '' },
          { type: 'display', mode: originalTr.document.displayMode ?? 'source' },
        ] })).ok, 'final translation restore');
        c.dispose();
      }
    }
    report.status = 'passed';
  } catch (error) { report.status = 'failed'; report.error = String(error); throw error; }
  finally { await engine.openStellaSession(cases[0][1]); checkpoint(report); }
  return report;
};

// Start a held stream so the real, visible stop button can be clicked with native input.
module.exports.prepareStop = async function(app, engine, checkpoint) {
  if (app.vault.getName() !== 't') throw Error('test vault only');
  const file = 'GGAI/SCENARIOS/런타임 20단계 검증 전용/SESSIONS/런타임 20단계 검증 전용 261012/session.json';
  await engine.flushSessionEdits(file, { convert: false });
  const c = await engine.connectSessionView(file), original = c.document(), tr = await c.translations();
  if (c.snapshot().session.meta.id !== 'b9491e68-fc96-4e26-bb9a-b0f53574dc7d') throw Error('ID mismatch');
  await c.translate(tr.version, { operations: [{ type: 'display', mode: 'source' }] });
  await engine.openStellaSession(file);
  const views = [];
  app.workspace.iterateAllLeaves(l => { if (l.view.getSessionFile?.() === file) views.push(l.view); });
  if (views.length !== 1) throw Error('one view required');
  const v = views[0], ai = v.ai, resolve = engine.resolveActiveSettings;
  const profile = engine.ai.listGenerationProfiles().find(p => p.kind === 'chat');
  const work = engine.store.acquireSessionWork(v.session);
  if (!profile || !work) throw Error('profile/lease missing');
  let fallback = false, timeout;
  const noticesBefore = new Set(document.querySelectorAll('.notice'));
  const report = { status: 'waiting-for-native-stop', streamReached: false };
  engine.resolveActiveSettings = async function(target, ...args) {
    const s = await resolve.call(this, target, ...args);
    return target === file ? { ...s, modelProfileId: profile.id, trimIncomplete: false } : s;
  };
  v.ai = new Proxy(ai, { get(target, key) {
    if (key === 'chatStream') return async function* (request) {
      report.streamReached = true;
      yield { type: 'text-delta', delta: '\n실제 중단 버튼을 누른 뒤에도 이 부분 응답을 보존합니다.' };
      checkpoint(report);
      await new Promise((_, reject) => {
        request.signal.addEventListener('abort', () => reject(Object.assign(Error('stop'), { code: 'cancelled' })), { once: true });
        timeout = setTimeout(() => { fallback = true; v.generation?.abort.abort(); }, 120000);
      });
    };
    if (key === 'generate') return async () => { throw Error('unexpected text transport'); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  void v.runGeneration(original.leafId, 'ai-continue', work).then(async () => {
    report.partialSaved = c.document().text.includes('실제 중단 버튼을 누른 뒤에도');
    report.diskLeafMatches = JSON.parse(await app.vault.adapter.read(file)).meta.activeLeafId === c.document().leafId;
    report.uiReleased = !v.generation;
    report.fallbackUsed = fallback;
    report.notices = [...document.querySelectorAll('.notice')].filter(n => !noticesBefore.has(n)).map(n => n.textContent);
    report.correctNotice = report.notices.includes('생성을 중단했습니다. 받은 내용이 있으면 정리 후 저장합니다.');
    report.status = report.partialSaved && report.diskLeafMatches && report.uiReleased && !fallback && report.correctNotice ? 'passed' : 'failed';
  }).catch(error => { report.status = 'failed'; report.error = String(error); }).finally(async () => {
    clearTimeout(timeout); v.ai = ai; engine.resolveActiveSettings = resolve; work.release();
    try {
      report.restoreBranch = await c.navigate({ action: 'select', expectedLeafId: c.document().leafId, nodeId: original.leafId });
      report.restoreDisplay = await c.translate((await c.translations()).version, { operations: [{ type: 'display', mode: tr.document.displayMode }] });
    } finally { c.dispose(); checkpoint(report); }
  });
};
