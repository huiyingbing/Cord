// Upgrades older databases, which can hold text saved in Chinese.

import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CORE_DB_FILENAME } from '../../contracts/core.js'
import { INITIAL_WORK_DEFAULTS } from '../../contracts/conversation.js'
import { callTool, FakeEngine, fakeDeps, inDirectory, nameLine, toolText, waitFor } from '../../tests/acceptance/helpers.js'
import { createCore } from '../index.js'
import { initializeDatabase, migrations, readSchemaVersion } from './database.js'

describe('database initialization', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cord-db-'))
    file = join(dir, CORE_DB_FILENAME)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('retries a user message from v21 and accepts a follow-up on the preserved session', async () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 21))
      old.exec(`
        INSERT INTO conversation (id,kind,config,createdAt) VALUES
          ('main','assistant','{"engine":"claude_code","model":"A","effort":"high","approvalMode":"ask"}',1);
        INSERT INTO engine_session (conversationId,engine,sessionId) VALUES ('main','claude_code','original');
        INSERT INTO run (id,conversationId,engine,model,effort,approvalMode,attempt,status,startedAt,hasSession)
          VALUES ('r','main','claude_code','A','high','ask',1,'running',2,1);
        INSERT INTO message (id,conversationId,author,text,createdAt,delivery,runId) VALUES
          ('question','main','user','Start export',2,'sent',NULL), ('reply','main','agent','Starting',2,NULL,'r');
        INSERT INTO run_input VALUES ('r',0,'question');
      `)
    } finally {
      old.close()
    }
    const deps = fakeDeps(dir)
    const engine = deps.engines.claude_code as FakeEngine
    const core = createCore(deps)
    try {
      expect(core.schemaVersion()).toBe(22)
      expect(core.retryRun('r').userMessageIds).toEqual(['question'])
      expect(engine.last.input).toMatchObject({ followUp: false, sessionId: 'original', prompt: 'Start export' })
      engine.last.finish()
      await core.idle()
      core.startFollowUp({ conversationId: 'main', engine: 'claude_code', sessionId: 'original', commands: ['Export'] })
      expect(engine.last.input).toMatchObject({ followUp: true, sessionId: 'original', model: 'A', effort: 'high' })
      engine.last.finish()
      await core.idle()
      expect(core.getConversationView('main').messages[1]?.text).toBe('Starting')
    } finally {
      core.close()
    }
  })

  it('resumes v20 sessions with unread projects and resends rules until each session completes', async () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 20))
      old.exec(`
        INSERT INTO workspace (id,name,folder,goal,deliverTo,format,createdAt)
          VALUES ('w','Admissions','/test','','','',1);
        INSERT INTO workspace_record (workspaceId,text,updatedAt) VALUES ('w','Keep the original brief',2);
        INSERT INTO work_item (id,workspaceId,title,description,position,engine,model,priority,createdAt,approvalMode)
          VALUES ('i','w','Report','',0,'codex','A','medium',2,'ask');
        INSERT INTO conversation VALUES ('item','work_item','{}',3,'i'),
          ('main','assistant','{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}',3,NULL);
        INSERT INTO engine_session VALUES ('main','codex','previous-main'),('item','codex','previous-item');
        INSERT INTO run (id,conversationId,engine,model,approvalMode,attempt,status,startedAt,endedAt,hasSession)
          VALUES ('r','main','codex','A','ask',1,'completed',4,5,1);
        INSERT INTO message (id,conversationId,author,text,createdAt,runId)
          VALUES ('answer','main','agent','I have read the brief',4,'r');
        INSERT INTO plan (id,conversationId,runId,proposed,draft,createdAt,record)
          VALUES ('pending','main','r','{"name":"Future","folder":"/test","goal":"","deliverTo":"","format":"","items":[]}',
          '{"name":"Future","folder":"/test","goal":"","deliverTo":"","format":"","items":[]}',5,'A future brief');
      `)
    } finally {
      old.close()
    }
    const deps = fakeDeps(dir)
    const engine = deps.engines.codex as FakeEngine
    const core = createCore(deps)
    try {
      for (const id of ['main', 'item']) {
        core.sendMessage(id, 'Resume')
        expect(engine.last.input).toMatchObject({ sessionId: 'previous-' + id, rulesUpdated: true })
        if (id === 'main') {
          expect(inDirectory(engine.last.input, 'w')?.read).toBe('no')
          expect(inDirectory(engine.last.input, 'pending')?.read).toBe('no')
          const result = await callTool(core, engine.last, 'read_workspace', { workspaceId: 'w' })
          expect(toolText(result)).toContain('Keep the original brief')
        } else {
          expect(engine.last.input.workspaceRecord).toBe('Keep the original brief')
        }
        const previousRun = engine.last.input.runId
        engine.last.fail('network')
        await waitFor(() => engine.last.input.prompt === 'Resume' && engine.last.input.runId !== previousRun)
        expect(engine.last.input.rulesUpdated).toBe(true)
        if (id === 'main') expect(inDirectory(engine.last.input, 'w')?.read).toBe('no')
        engine.last.finish()
        await core.idle()
        core.sendMessage(id, 'Ready')
        expect(engine.last.input).toMatchObject({ sessionId: 'previous-' + id, rulesUpdated: false })
        engine.last.finish()
        await core.idle()
      }
      expect(core.schemaVersion()).toBe(22)
    } finally {
      core.close()
    }
  })

  const oldTopic = { workspace: 'Admissions', workItem: 'Verify data', topic: 'Book tickets', userMessage: 'Buy a ticket' }
  const oldRecent = { recentConversation: [{ author: 'user', text: 'Original question' }] }
  it('passes only unseen messages on an engine switch after a v16 handoff was interrupted and later resolved', () => {
    const deps = fakeDeps(dir)
    const db = new Database(file)
    try {
      initializeDatabase(db, migrations.slice(0, 16))
      db.exec(`
        INSERT INTO conversation (id,kind,config,createdAt) VALUES
          ('main','assistant','{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}',1);
        INSERT INTO engine_session VALUES ('main','codex','cx'),('main','claude_code','cc');
        INSERT INTO run (id,conversationId,engine,model,approvalMode,attempt,status,startedAt,endedAt,errorKind) VALUES
          ('old','main','codex','A','ask',1,'completed',2,3,NULL),
          ('seen','main','claude_code','B','ask',1,'completed',4,5,NULL),
          ('take','main','codex','A','ask',1,'failed',6,7,'crashed'),
          ('done','main','codex','A','ask',1,'completed',8,9,NULL);
        INSERT INTO message (id,conversationId,author,text,createdAt,runId) VALUES
          ('a','main','agent','Old reply',2,'old'),('b','main','agent','Understood',4,'seen'),
          ('c','main','agent','',6,'take'),('d','main','agent','Latest reply',8,'done');
      `)
      db.prepare("UPDATE run SET handoff = ? WHERE id = 'take'").run(JSON.stringify(oldTopic))
    } finally {
      db.close()
    }
    const core = createCore(deps)
    try {
      core.updateConversationConfig('main', { engine: 'claude_code', model: 'B' })
      core.sendMessage('main', 'Continue')
      const input = (deps.engines.claude_code as FakeEngine).last.input
      expect(JSON.parse(input.handoff!)).toEqual({
        recentConversation: [{ author: 'agent', engine: 'codex', text: 'Latest reply' }]
      })
      expect(input.cordInstructions).not.toContain('里提到：')
    } finally {
      core.close()
    }
  })

  it.each([
    ['a topic handoff', JSON.stringify(oldTopic)],
    ['recent messages', JSON.stringify(oldRecent)],
    ['a topic with recent messages', JSON.stringify({ ...oldTopic, ...oldRecent })],
    ['a work item handoff', '工作项交接\nRecent conversation (oldest first):\nuser: Original question']
  ])('preserves v16 messages and retries %s unchanged', (_, handoff) => {
    const item = !handoff.startsWith('{')
    const id = item ? 'item' : 'main'
    const engine = item ? 'claude_code' : 'codex'
    const deps = fakeDeps(dir)
    const db = new Database(file)
    try {
      initializeDatabase(db, migrations.slice(0, 16))
      db.exec(`
        INSERT INTO workspace (id,name,folder,goal,deliverTo,format,createdAt) VALUES ('w','Admissions','/test','','','',1);
        INSERT INTO work_item (id,workspaceId,title,description,position,engine,model,priority,createdAt)
          VALUES ('i','w','Verify data','',0,'claude_code','B','medium',2);
        INSERT INTO conversation VALUES ('item','work_item','{"approvalMode":"ask"}',3,'i'),
          ('main','assistant','{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}',3,NULL);
      `)
      db.prepare(`INSERT INTO run (id,conversationId,engine,model,approvalMode,attempt,status,startedAt,endedAt,errorKind,handoff)
        VALUES ('r',?,?,'A','ask',1,'failed',4,5,'not_logged_in',?)`).run(id, engine, handoff)
      db.prepare(`INSERT INTO message (id,conversationId,author,text,createdAt,runId)
        VALUES ('a',?,'assistant','Old notification',3,NULL),('b',?,'agent','',4,'r')`).run(id, id)
    } finally {
      db.close()
    }
    const core = createCore(deps)
    try {
      const messages = core.getConversationView(id).messages
      expect(messages.map(m => m.text)).toEqual(['Old notification', ''])
      expect(messages.every(m => !('signedOut' in m))).toBe(true)
      core.retryRun('r')
      const input = (deps.engines[engine] as FakeEngine).last.input
      expect(input.handoff).toBe(handoff)
      expect(input.cordInstructions.includes('里提到：')).toBe(handoff.includes('"topic"'))
      expect(input.cordInstructions.includes('recentConversation')).toBe(handoff.includes('"recentConversation"'))
      expect(core.schemaVersion()).toBe(22)
    } finally {
      core.close()
    }
  })

  it('expires duplicate v15 plans in creation order and retries a rolled-back upgrade on reopen', () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 15))
      old.exec(`
        INSERT INTO conversation (id,kind,config,createdAt) VALUES
          ('c','assistant','{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}',1);
        INSERT INTO run (id,conversationId,engine,model,approvalMode,attempt,status,startedAt,endedAt)
          VALUES ('r','c','codex','A','ask',1,'completed',2,3);
        INSERT INTO workspace (id,name,folder,goal,deliverTo,format,createdAt) VALUES ('w','B','/w','','','',4);
      `)
      for (const name of ['A/1', 'B', 'C', 'a:1', 'New B']) {
        const config = JSON.stringify({ name, folder: '/test', goal: '', deliverTo: '', format: '', items: [
          { key: 'i', title: 'Draft', description: '', engine: 'codex', model: 'A',
            start: null, due: null, priority: 'medium', dependsOn: [] }
        ] })
        old.prepare(`INSERT INTO plan (id,conversationId,runId,proposed,draft,createdAt,proposedCount,record)
          VALUES (?,'c','r',?,?,3,1,?)`).run(name, config, config, name === 'a:1' ? '' : name)
      }
      old.exec(`
        UPDATE plan SET status='applied', workspaceId='w', appliedAt=4, record='',
          proposed=json_set(proposed,'$.name','B') WHERE id='New B';
        INSERT INTO plan (id,conversationId,runId,workspaceId,proposed,draft,createdAt,status,appliedAt)
          SELECT 'more','c','r','w',proposed,draft,5,'applied',6 FROM plan WHERE id='C';
        CREATE TEMP TRIGGER fail_upgrade BEFORE UPDATE ON plan WHEN OLD.id='B'
          BEGIN SELECT RAISE(ABORT, 'interrupt upgrade'); END;
      `)
      expect(() => initializeDatabase(old)).toThrow('interrupt upgrade')
      expect(readSchemaVersion(old)).toBe(15)
      expect(old.prepare('SELECT record FROM plan ORDER BY seq').pluck().all()).toEqual(['A/1', 'B', 'C', '', '', ''])
      expect(old.prepare('PRAGMA table_info(plan)').all()).not.toContainEqual(expect.objectContaining({ name: 'replacedBy' }))
    } finally {
      old.close()
    }
    const core = createCore(fakeDeps(dir))
    try {
      const plans = core.getConversationView('c').plans
      expect(plans.map(p => p.status)).toEqual(['expired', 'expired', 'open', 'open', 'applied', 'applied'])
      expect(() => core.applyPlan('B', plans[1]!.draft)).toThrow('CORE_PLAN_EXPIRED')
      const ws = core.applyPlan('a:1', plans[3]!.draft)
      expect(core.getWorkspaceRecord(ws.workspace.id).text).toBe(`${nameLine('a:1')}\nA/1`)
      const db = new Database(file, { readonly: true })
      try {
        expect(db.prepare('SELECT record FROM plan ORDER BY seq').pluck().all()).toEqual(['', '', 'C', '', '', ''])
      } finally {
        db.close()
      }
    } finally {
      core.close()
    }
  })

  it('moves notes from a v14 plan at creation, with or without additional context supplied by plan ID', async () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 14))
      old.exec(`
        INSERT INTO conversation (id,kind,config,createdAt) VALUES
          ('c','assistant','{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}',1);
        INSERT INTO run (id,conversationId,engine,model,approvalMode,attempt,status,startedAt,endedAt)
          VALUES ('r','c','codex','A','ask',1,'completed',2,3);
      `)
      for (const name of ['A', 'B']) {
        const config = JSON.stringify({ name, folder: '/test', goal: '', deliverTo: '', format: '', items: [
          { key: 'i', title: 'Draft', description: '', engine: 'codex', model: 'A',
            start: null, due: null, priority: 'medium', dependsOn: [] }
        ] })
        old.prepare(`INSERT INTO plan (id,conversationId,runId,proposed,draft,createdAt,proposedCount)
          VALUES (?,'c','r',?,?,3,1)`).run(name, config, config)
      }
    } finally {
      old.close()
    }
    const deps = fakeDeps(dir)
    const core = createCore(deps)
    const reader = new Database(file, { readonly: true })
    try {
      const [a, b] = core.getConversationView('c').plans
      const first = core.applyPlan(a!.id, a!.draft)
      expect(core.getWorkspaceRecord(first.workspace.id)).toEqual({
        workspaceId: first.workspace.id, text: nameLine(first.workspace.name), updatedAt: first.workspace.createdAt
      })
      core.sendMessage('c', 'Add context')
      const reply = await callTool(core, (deps.engines.codex as FakeEngine).last, 'add_to_record',
        { planId: b!.id, text: 'Budget of 30,000' })
      expect(reply.body).toMatchObject({ result: { isError: false } })
      const card = () => JSON.stringify(reader.prepare('SELECT * FROM plan WHERE id = ?').get(b!.id))
      expect(card()).toContain('Budget of 30,000')
      const second = core.applyPlan(b!.id, b!.draft)
      expect(core.getWorkspaceRecord(second.workspace.id).text).toContain('Budget of 30,000')
      expect(card()).not.toContain('Budget of 30,000')
    } finally {
      reader.close()
      core.close()
    }
  })

  it('keeps duplicate names and settings while expiring v13 plans on configuration changes other than effort', () => {
    const old = new Database(file)
    const row = { key: 'i', title: 'Draft', description: '', engine: 'codex', model: 'A',
      start: null, due: null, priority: 'medium', dependsOn: [] }
    const proposal = JSON.stringify({ name: 'Project', folder: '/test', goal: '', deliverTo: '', format: '',
      items: [row, { ...row, key: 'new' }] })
    try {
      initializeDatabase(old, migrations.slice(0, 13))
      old.exec(`
        UPDATE app_settings SET userName='Robin', workDefaults='{"codex":{"model":"custom","effort":"low"}}';
        INSERT INTO workspace (id,name,folder,goal,deliverTo,format,createdAt) VALUES
          ('w','Project','/test','','','',1), ('x','Project','/x','','','',1), ('y','Other','/y','','','',1);
        INSERT INTO work_item (id,workspaceId,title,description,position,engine,model,effort,priority,createdAt)
          VALUES ('i','w','Draft','',0,'codex','A','high','medium',1);
        INSERT INTO conversation (id,kind,config,createdAt) VALUES
          ('c','assistant','{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}',1);
        INSERT INTO run (id,conversationId,engine,model,approvalMode,attempt,status,startedAt,endedAt)
          VALUES ('r','c','codex','A','ask',1,'completed',2,3);
      `)
      old.prepare(`INSERT INTO plan (id,conversationId,runId,workspaceId,proposed,draft,createdAt,proposedCount)
        VALUES ('p','c','r','w',?,?,3,1)`).run(proposal, proposal)
    } finally {
      old.close()
    }
    const core = createCore(fakeDeps(dir))
    try {
      const card = () => core.getConversationView('c').plans[0]!
      expect(card().status).toBe('open')
      const config = { ...core.getWorkspaceConfig('w'), folder: '/changed' }
      expect(core.updateWorkspace('w', config).workspace.folder).toBe('/changed')
      expect(card().status).toBe('expired')
      expect(() => core.applyPlan('p', card().draft)).toThrow('CORE_PLAN_EXPIRED')
      expect(() => core.updateWorkspace('w', { ...config, name: 'Other' })).toThrow('CORE_NAME_TAKEN')
      expect(core.getSettings()).toMatchObject({ avatar: null, userName: 'Robin',
        workDefaults: { codex: { model: 'custom', effort: 'low' } } })
      expect(core.schemaVersion()).toBe(22)
    } finally {
      core.close()
    }
  })

  it('migrates v12 notes, signatures and timestamps in order and drops Workspace deadlines', () => {
    const old = new Database(file)
    const at = new Date(2026, 11, 21, 12).getTime()
    try {
      initializeDatabase(old, migrations.slice(0, 12))
      old.exec(`
        INSERT INTO workspace (id,name,folder,goal,deliverTo,format,deadline,createdAt) VALUES
          ('w','Project','/test','','','','2099-01-01',1), ('e','Empty','/test','','','','2099-01-01',1);
        INSERT INTO work_item (id,workspaceId,title,description,position,engine,model,priority,createdAt) VALUES
          ('i','w','Draft','',0,'codex','A','medium',1), ('j','w','Double-check','',1,'claude_code','B','medium',1);
        INSERT INTO background (id,workspaceId,text,author,workItemId,createdAt,updatedAt) VALUES
          ('b','w','A','codex','i',${at},${at+10}),
          ('a','w',' B ','user',NULL,${at},${at}),
          ('c','w','C','claude_code','j',${at},${at+1});
        DELETE FROM work_item WHERE id='j';
      `)
    } finally {
      old.close()
    }
    const core = createCore(fakeDeps(dir))
    try {
      expect(core.getWorkspaceRecord('w')).toEqual({
        workspaceId: 'w', updatedAt: at + 10,
        text: 'Arecord.signature{who=Codex,title=Draft,date=12/21}\n B \nCrecord.signatureNoItem{who=Claude Code,date=12/21}'
      })
      expect(core.getWorkspaceRecord('e')).toEqual({ workspaceId: 'e', text: '', updatedAt: null })
      expect(core.listWorkspaces().map(view => view.workspace.deadline)).toEqual([null, null])
      expect(core.getWorkspaceConfig('w').items[0]?.due).toBeNull()
    } finally {
      core.close()
    }
    const migrated = new Database(file)
    try {
      expect(migrated.prepare("SELECT 1 FROM sqlite_schema WHERE name='background'").get()).toBeUndefined()
      expect(migrated.prepare("SELECT 1 FROM pragma_table_info('workspace') WHERE name='deadline'").get()).toBeUndefined()
    } finally {
      migrated.close()
    }
  })

  it('records only the schema version in v1 without creating application tables', () => {
    const first = new Database(file)
    try {
      initializeDatabase(first, migrations.slice(0, 1))
      expect(readSchemaVersion(first)).toBe(1)
    } finally {
      first.close()
    }
    const db = new Database(file, { readonly: true })
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(1)
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()).toEqual([])
    } finally {
      db.close()
    }
  })

  it('preserves legacy data and enables new tables when upgrading from v1 through v2 to the current schema', () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 1))
      old.exec("CREATE TABLE legacy(note TEXT); INSERT INTO legacy VALUES ('Keep')")
      expect(old.pragma('user_version', { simple: true })).toBe(1)
      initializeDatabase(old, migrations.slice(0, 2))
      expect(readSchemaVersion(old)).toBe(2)
      expect(old.prepare('SELECT note FROM legacy').all()).toEqual([{ note: 'Keep' }])
    } finally {
      old.close()
    }

    const core = createCore(fakeDeps(dir))
    try {
      expect(core.schemaVersion()).toBe(migrations.length)
      core.completeOnboarding('/test/Project')
    } finally {
      core.close()
    }
    const reopened = new Database(file, { readonly: true })
    try {
      expect(reopened.pragma('user_version', { simple: true })).toBe(migrations.length)
      expect(reopened.prepare('SELECT note FROM legacy').all()).toEqual([{ note: 'Keep' }])
    } finally {
      reopened.close()
    }
  })

  it('restores v2 run inputs, partial replies and queued messages and accepts template messages without a run ID', async () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 2))
      old.exec(`
        UPDATE app_settings SET defaultFolder = '/old';
        INSERT INTO conversation VALUES
          ('c', 'assistant', '{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}', 1);
        INSERT INTO engine_session VALUES ('c', 'codex', 'previous');
        INSERT INTO run VALUES (1, 'r', 'c', 'codex', 'A', NULL, 'ask', 1, 'running', NULL, 2, NULL);
        INSERT INTO message VALUES
          (2, 'u', 'c', 'user', 'Original message', 2, 'sent', NULL),
          (4, 'a', 'c', 'agent', 'Partial reply', 2, NULL, 'r'),
          (5, 'q', 'c', 'user', 'More details', 2, 'queued', NULL);
        INSERT INTO run_input VALUES ('r', 0, 'u');
        INSERT INTO run_tool VALUES ('r', 't', 'test', 'Tool', 'ok');
      `)
    } finally {
      old.close()
    }

    const deps = fakeDeps(dir)
    const core = createCore(deps)
    try {
      expect(core.schemaVersion()).toBe(migrations.length)
      const db = new Database(file)
      try {
        db.exec("INSERT INTO message (id, conversationId, author, text, createdAt) VALUES ('n', 'c', 'assistant', 'Template', 3)")
        expect(db.pragma('foreign_key_check')).toEqual([])
        expect(() => db.exec("DELETE FROM message WHERE id = 'u'")).toThrow(/FOREIGN KEY/)
      } finally {
        db.close()
      }
      expect(core.getSettings().defaultFolder).toBe('/old')
      expect(core.getConversationView('c')).toMatchObject({
        plans: [], tools: [{ toolCallId: 't', status: 'ok' }],
        runs: [{ status: 'interrupted', userMessageIds: ['u'], replyMessageId: 'a' }],
        messages: [{ id: 'u' }, { text: 'Partial reply' }, { delivery: 'queued' }, { author: 'assistant', text: 'Template' }]
      })
      expect(core.retryRun('r').userMessageIds).toEqual(['u', 'q'])
      const retry = (deps.engines.codex as FakeEngine).last
      expect(retry.input).toMatchObject({ prompt: 'Original message\n\nMore details', sessionId: 'previous', memory: '', customInstructions: '' })
      retry.finish()
      await core.idle()
    } finally {
      core.close()
    }
  })

  it('adds null start dates to v3 work items, proposals and drafts while preserving due dates and dependencies', () => {
    const old = new Database(file)
    const first = {
      key: 'a', title: 'Draft', description: '', engine: 'codex', model: 'A',
      due: '2026-12-12', priority: 'medium', dependsOn: []
    }
    const second = { ...first, key: 'b', title: 'Review', due: null, dependsOn: ['a'] }
    const proposed = {
      name: 'Report', folder: '/test', goal: '', deliverTo: '', format: '', items: [first, second]
    }
    const draft = { ...proposed, items: [{ ...first, due: '2026-12-14' }] }
    try {
      initializeDatabase(old, migrations.slice(0, 3))
      old.exec(`
        INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
          VALUES ('w', 'Report', '/test', '', '', '', 1);
        INSERT INTO work_item VALUES
          ('a', 'w', 'Draft', '', 0, 'codex', 'A', NULL, '2026-12-12', 'medium', 'done', 2),
          ('b', 'w', 'Review', '', 1, 'codex', 'A', NULL, NULL, 'medium', 'todo', 2);
        INSERT INTO dependency VALUES ('b', 'a', 0);
        INSERT INTO conversation VALUES
          ('c', 'assistant', '{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}', 1);
        INSERT INTO run VALUES (1, 'r', 'c', 'codex', 'A', NULL, 'ask', 1, 'completed', NULL, 2, 3);
      `)
      const insertPlan = old.prepare(`
        INSERT INTO plan (id, conversationId, runId, workspaceId, proposed, draft, createdAt)
          VALUES (?, 'c', 'r', 'w', ?, ?, 2)
      `)
      insertPlan.run('p', JSON.stringify({ ...proposed, deadline: '2027-01-01' }), JSON.stringify({ ...draft, deadline: null }))
      insertPlan.run('empty', JSON.stringify(proposed), JSON.stringify({ ...draft, items: [] }))
    } finally {
      old.close()
    }

    const core = createCore(fakeDeps(dir))
    try {
      expect(core.getWorkspace('w').items).toMatchObject([
        { id: 'a', title: 'Draft', start: null, due: '2026-12-12', status: 'done' },
        { id: 'b', title: 'Review', start: null, due: null, dependsOn: ['a'] }
      ])
      expect(core.schemaVersion()).toBe(22)
      const plans = core.getConversationView('c').plans
      const plan = plans[0]!
      expect(plan.proposed).toEqual({ ...proposed, items: [{ ...first, start: null }, { ...second, start: null }] })
      expect(plan.draft).toEqual({ ...draft, items: [{ ...first, start: null, due: '2026-12-14' }] })
      expect(plans[1]!.draft).toEqual({ ...draft, items: [] })
      expect(core.savePlanDraft('p', plan.draft)).toEqual(plan)
    } finally {
      core.close()
    }
  })

  it('keeps the v4 main chat, run inputs and work items and starts with empty Workspace notes', () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 4))
      expect(readSchemaVersion(old)).toBe(4)
      old.exec(`
        INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
          VALUES ('w', 'Report', '/test', 'Present results', 'Principal', 'Document', 1);
        INSERT INTO work_item VALUES
          ('i', 'w', 'Draft', 'Write a summary', 0, 'codex', 'A', 'high', '2026-12-18', 'low', 'in_progress', 2, '2026-12-15');
        INSERT INTO conversation VALUES
          ('c', 'assistant', '{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}', 1);
        INSERT INTO run VALUES (1, 'r', 'c', 'codex', 'A', NULL, 'ask', 1, 'completed', NULL, 2, 3);
        INSERT INTO message VALUES
          (1, 'u', 'c', 'user', 'Create a Workspace', 2, 'sent', NULL),
          (2, 'a', 'c', 'agent', 'Proposal', 2, NULL, 'r'),
          (4, 's', 'c', 'assistant', 'Workspace created', 3, NULL, NULL);
        INSERT INTO run_input VALUES ('r', 0, 'u');
      `)
    } finally {
      old.close()
    }
    const core = createCore(fakeDeps(dir))
    try {
      expect(core.schemaVersion()).toBe(22)
      expect(core.getConversationView('c')).toMatchObject({
        conversation: { kind: 'assistant', workItemId: null },
        messages: [{ id: 'u' }, { id: 'a' }, { author: 'assistant', text: 'Workspace created' }],
        runs: [{ userMessageIds: ['u'], replyMessageId: 'a' }]
      })
      expect(core.getWorkspace('w').items).toMatchObject([{
        id: 'i', title: 'Draft', status: 'in_progress', start: '2026-12-15', due: '2026-12-18', effort: 'high'
      }])
      expect(core.getWorkspaceRecord('w')).toEqual({ workspaceId: 'w', text: '', updatedAt: null })
      expect(core.openWorkItemConversation('i')).toMatchObject({
        workItemId: 'i', config: { engine: 'codex', model: 'A', effort: 'high', approvalMode: 'ask' }
      })
    } finally {
      core.close()
    }
  })

  it('reuses the v5 session and status but still introduces work items with only an edit notification', () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 5))
      expect(readSchemaVersion(old)).toBe(5)
      old.exec(`
        INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
          VALUES ('w', 'Report', '/test', 'Present results', 'Principal', 'Document', 1);
        INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, status, createdAt)
          VALUES ('i', 'w', 'Draft', 'Write a summary', 0, 'codex', 'A', 'low', 'in_progress', 2);
        INSERT INTO conversation VALUES ('c', 'work_item', '{"approvalMode":"ask"}', 3, 'i');
        INSERT INTO message (id, conversationId, author, kind, text, createdAt)
          VALUES ('n', 'c', 'note', 'event', 'Title changed', 3);
      `)
    } finally {
      old.close()
    }
    const core = createCore(fakeDeps(dir))
    try {
      expect(core.schemaVersion()).toBe(22)
      expect(core.getConversationView('c')).toMatchObject({ artifacts: [], sentQuestions: [], runs: [] })
      expect(core.enterWorkItem('i').id).toBe('c')
      core.enterWorkItem('i')
      expect(core.getConversationView('c')).toMatchObject({
        messages: [{ id: 'n', text: 'Title changed' }, { kind: 'joined' }, { author: 'assistant' }, { author: 'agent' }],
        runs: [{ userMessageIds: [] }]
      })
      expect(core.getWorkspace('w').items[0]!.status).toBe('in_progress')
    } finally {
      core.close()
    }
  })

  it('defaults v6 file references to empty and sends queued text unchanged with an explicit empty list', () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 6))
      expect(readSchemaVersion(old)).toBe(6)
      old.exec(`
        INSERT INTO conversation (id, kind, config, createdAt) VALUES
          ('c', 'assistant', '{"engine":"codex","model":"A","effort":null,"approvalMode":"ask"}', 1);
        INSERT INTO message (id, conversationId, author, text, createdAt, delivery) VALUES
          ('u', 'c', 'user', 'Earlier', 2, 'sent'), ('q', 'c', 'user', 'Queued', 3, 'queued');
      `)
    } finally {
      old.close()
    }
    const deps = fakeDeps(dir)
    const core = createCore(deps)
    try {
      expect(core.getConversationView('c').messages).toMatchObject([
        { id: 'u', text: 'Earlier', delivery: 'sent', files: [] },
        { id: 'q', text: 'Queued', delivery: 'queued', files: [] }
      ])
      expect(core.schemaVersion()).toBe(22)
      expect(core.sendMessage('c', 'Continue', [])).toMatchObject({ files: [], delivery: 'sent' })
      expect((deps.engines.codex as FakeEngine).last.input.prompt).toBe('Queued\n\nContinue')
    } finally {
      core.close()
    }
  })

  it('links v7 notes to work items only through source messages and retains them when a work item is deleted', () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 7))
      expect(readSchemaVersion(old)).toBe(7)
      old.exec(`
        INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
          VALUES ('w', 'Report', '/test', 'Present results', 'Principal', 'Document', 1);
        INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, priority, createdAt) VALUES
          ('i', 'w', 'Draft', '', 0, 'codex', 'A', 'low', 2),
          ('j', 'w', 'Double-check', '', 1, 'codex', 'A', 'low', 2);
        INSERT INTO conversation VALUES ('c', 'work_item', '{"approvalMode":"ask"}', 3, 'i');
        INSERT INTO message (id, conversationId, author, text, createdAt, delivery)
          VALUES ('u', 'c', 'user', 'Budget of 20,000', 4, 'sent');
        INSERT INTO background (id, workspaceId, text, author, sourceMessageId, createdAt, updatedAt) VALUES
          ('a', 'w', 'Budget of 20,000', 'codex', 'u', 5, 5),
          ('b', 'w', 'Tax included', 'codex', NULL, 6, 6),
          ('d', 'w', 'In person', 'user', NULL, 7, 7);
      `)
    } finally {
      old.close()
    }
    const core = createCore(fakeDeps(dir))
    try {
      const date = new Date(5)
      const day = `${date.getMonth() + 1}/${date.getDate()}`
      const text = `Budget of 20,000record.signature{who=Codex,title=Draft,date=${day}}\nTax includedrecord.signatureNoItem{who=Codex,date=${day}}\nIn person`
      expect(core.getWorkspaceRecord('w')).toEqual({ workspaceId: 'w', text, updatedAt: 7 })
      expect(core.schemaVersion()).toBe(22)
      core.setWorkspaceRecord('w', text.replace('20,000', '30,000'))
      const config = core.getWorkspaceConfig('w')
      config.items.shift()
      core.updateWorkspace('w', config)
      expect(core.getWorkspaceRecord('w').text).toBe(text.replace('20,000', '30,000'))
    } finally {
      core.close()
    }
  })

  it('adds the user name and both engine defaults to v11 without changing work item models or effort', () => {
    const old = new Database(file)
    try {
      initializeDatabase(old, migrations.slice(0, 11))
      expect(readSchemaVersion(old)).toBe(11)
      old.exec(`
        INSERT INTO workspace (id, name, folder, goal, deliverTo, format, createdAt)
          VALUES ('w', 'Old project', '/test', '', '', '', 1);
        INSERT INTO work_item (id, workspaceId, title, description, position, engine, model, effort, priority, createdAt)
          VALUES ('a', 'w', 'Draft', '', 0, 'codex', 'legacy', 'low', 'medium', 2),
                 ('b', 'w', 'Double-check', '', 1, 'claude_code', 'opus', NULL, 'medium', 2);
      `)
    } finally {
      old.close()
    }
    const core = createCore(fakeDeps(dir))
    try {
      expect(core.getSettings()).toMatchObject({ userName: '', workDefaults: INITIAL_WORK_DEFAULTS })
      expect(core.schemaVersion()).toBe(22)
      expect(core.getWorkspace('w').items).toMatchObject([
        { id: 'a', model: 'legacy', effort: 'low' }, { id: 'b', model: 'opus', effort: null }
      ])
    } finally {
      core.close()
    }
  })

  it('enforces foreign keys after initialization even when the connection had them disabled', () => {
    const db = new Database(file)
    try {
      db.pragma('foreign_keys = OFF')
      initializeDatabase(db)
      db.exec(`
        CREATE TABLE parent(id INTEGER PRIMARY KEY);
        CREATE TABLE child(pid REFERENCES parent(id));
      `)
      expect(() => db.exec('INSERT INTO child VALUES (1)')).toThrow(/FOREIGN KEY/)
    } finally {
      db.close()
    }
  })

  it('rolls back only the failed migration and resumes from that step on reopen', () => {
    const steps = [
      'CREATE TABLE sample(id INTEGER PRIMARY KEY)',
      'INSERT INTO sample VALUES (1)',
      'ALTER TABLE sample ADD COLUMN label TEXT; INSERT INTO sample(id) VALUES (1)'
    ]
    const db = new Database(file)
    try {
      expect(() => initializeDatabase(db, steps)).toThrow(/UNIQUE/)
    } finally {
      db.close()
    }

    const reopened = new Database(file)
    try {
      expect(reopened.pragma('user_version', { simple: true })).toBe(2)
      expect(reopened.prepare('SELECT * FROM sample').all()).toEqual([{ id: 1 }])
      steps[2] = "ALTER TABLE sample ADD COLUMN label TEXT DEFAULT 'ok'"
      initializeDatabase(reopened, steps)
      expect(reopened.pragma('user_version', { simple: true })).toBe(3)
      expect(reopened.prepare('SELECT * FROM sample').all()).toEqual([{ id: 1, label: 'ok' }])
    } finally {
      reopened.close()
    }
  })

  it.each(['DELETE', 'WAL'])('refuses to open a newer database in %s mode and leaves the file unchanged', (mode) => {
    const db = new Database(file)
    try {
      db.pragma(`journal_mode = ${mode}`)
      db.pragma('user_version = 999')
    } finally {
      db.close()
    }
    const before = readFileSync(file)
    expect(() => createCore(fakeDeps(dir))).toThrow(/CORE_DB_VERSION_TOO_NEW/)
    expect(readFileSync(file)).toEqual(before)
  })

  it('detects a newer schema in the WAL without writing it back to the database', () => {
    const source = join(dir, 'source.db')
    const db = new Database(source)
    try {
      db.pragma('journal_mode = WAL')
      db.pragma('user_version = 999')
      copyFileSync(source, file)
      copyFileSync(source + '-wal', file + '-wal')
    } finally {
      db.close()
    }
    const before = readFileSync(file)
    const wal = readFileSync(file + '-wal')
    expect(() => createCore(fakeDeps(dir))).toThrow(/CORE_DB_VERSION_TOO_NEW/)
    expect(readFileSync(file)).toEqual(before)
    expect(readFileSync(file + '-wal')).toEqual(wal)
  })
})
