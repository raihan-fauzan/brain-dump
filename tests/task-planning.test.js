import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDocument, setProcessed, rawDump, parseTaskLine, extractTasks, taskStats, formatTaskLine, updateTask, setTaskState, addSubtask, archiveTask, removeTask, buildDirectDocument, isDirectEntry, referenceNotes, noteSummary, validTaskDate } from '../js/note.js';
import { normalizeOutput, SYSTEM_PROMPT } from '../js/llm.js';
import { renderDocument, renderTaskRow } from '../js/render.js';
import { createZip, readZip } from '../js/zip.js';
import { planImport } from '../js/importer.js';
const id = '2026-12-07-120000';
const source = () => setProcessed(buildDocument(id, 'Keep my original dump.'), '## Tasks\n- [ ] Launch\n  - [ ] Research\n    - [ ] Read brief\n  - [ ] Write\n- [ ] Other\n\n## Notes\n- A reference');
const at = (doc, text) => extractTasks(doc).find(t => t.text === text).lineIndex;

test('task metadata round trips and stays invisible in rendered text', () => {
  const line = formatTaskLine({ text:'Prepare <slides>', priority:'P0', deadline:'2026-12-12', workday:'2026-12-09' });
  const t = parseTaskLine(line);
  assert.equal(t.priority, 'P0'); assert.equal(t.deadline,'2026-12-12'); assert.equal(t.workday,'2026-12-09');
  assert.equal(t.text,'Prepare <slides>');
  const html = renderDocument(line, {linkTasks:true});
  assert.ok(html.includes('&lt;slides&gt;')); assert.ok(html.includes('Due:')); assert.ok(html.includes('Work:')); assert.ok(!html.includes('<!-- task:'));
});
test('dates are real calendar dates, not guessed or normalized', () => {
  for (const date of ['2026-02-30','2026-13-01','tomorrow','2026-2-1']) assert.equal(validTaskDate(date),false);
  assert.equal(validTaskDate('2028-02-29'),true);
  assert.throws(() => formatTaskLine({text:'task',deadline:'2026-02-30'}));
});
test('editing attributes and clearing them preserves text, state and nesting', () => {
  let doc = updateTask(source(), at(source(),'Research'), {priority:'P1',deadline:'2026-12-10',workday:'2026-12-08'});
  assert.equal(extractTasks(doc)[1].indent,2);
  doc = setTaskState(doc, at(doc,'Research'),'done');
  assert.equal(extractTasks(doc)[1].priority,'P1'); assert.equal(extractTasks(doc)[1].done,true);
  doc = updateTask(doc,at(doc,'Research'),{priority:'',deadline:'',workday:''});
  assert.equal(extractTasks(doc)[1].deadline,undefined); assert.equal(extractTasks(doc)[1].done,true);
  assert.equal(rawDump(doc),'Keep my original dump.');
});
test('Later priority uses the existing maybe-later state and can be cleared', () => {
  let doc=buildDirectDocument(id,'task',{text:'Someday',priority:'Later'});
  assert.equal(taskStats(doc).later,1); assert.equal(taskStats(doc).todo,0);
  doc=updateTask(doc,at(doc,'Someday'),{priority:'P2'});
  assert.equal(taskStats(doc).todo,1); assert.equal(extractTasks(doc)[0].priority,'P2');
});
test('subtasks append after existing descendants and report their parent', () => {
  let doc=addSubtask(source(),at(source(),'Launch'),{text:'Ship',priority:'P1'});
  assert.deepEqual(extractTasks(doc).map(t=>t.text), ['Launch','Research','Read brief','Write','Ship','Other']);
  const child=extractTasks(doc).find(t=>t.text==='Ship');
  assert.equal(child.depth,1); assert.equal(child.parentText,'Launch');
  doc=addSubtask(doc,child.lineIndex,{text:'Notify'});
  assert.equal(extractTasks(doc).find(t=>t.text==='Notify').depth,2);
});
test('archiving and restoring affect the entire subtree but not peers', () => {
  let doc=archiveTask(source(),at(source(),'Launch'));
  assert.equal(taskStats(doc).todo,1);
  assert.equal(extractTasks(doc).filter(t=>t.archived).length,4);
  assert.equal(extractTasks(doc).at(-1).archived,false);
  doc=archiveTask(doc,at(doc,'Launch'),false);
  assert.equal(taskStats(doc).todo,5); assert.equal(rawDump(doc),'Keep my original dump.');
});
test('inherited archive also hides imported children without metadata', () => {
  const doc='- [ ] Parent <!-- task:{"archived":true} -->\n  - [ ] Child\n- [ ] Peer';
  assert.equal(extractTasks(doc)[1].archived,true); assert.equal(taskStats(doc).todo,1);
});
test('deleting a subtree preserves peers, reference notes, and original dump', () => {
  const doc=removeTask(source(),at(source(),'Research'));
  assert.deepEqual(extractTasks(doc).map(t=>t.text),['Launch','Write','Other']);
  assert.deepEqual(referenceNotes(doc),['A reference']); assert.equal(rawDump(doc),'Keep my original dump.');
});
test('invalid task indices never mutate documents', () => {
  for(const fn of [removeTask,archiveTask,updateTask,addSubtask]) assert.equal(fn(source(),999,{text:'x'}),source());
});
test('direct task and note are processed entries, not fake brain dumps', () => {
  const task=buildDirectDocument(id,'task',{text:'Call Sam',priority:'P1'});
  const note=buildDirectDocument(id,'note','First line\nSecond line');
  assert.ok(isDirectEntry(task)); assert.ok(isDirectEntry(note)); assert.equal(rawDump(task),''); assert.equal(rawDump(note),'');
  assert.equal(extractTasks(task)[0].text,'Call Sam'); assert.deepEqual(referenceNotes(note),['First line','Second line']);
  assert.equal(noteSummary(task),'Call Sam'); assert.equal(noteSummary(note),'First line Second line');
  assert.ok(!renderDocument(note).includes('brain-dump:direct:'));
});
test('normalizer retains hierarchy, normalizes indent, and resets completed output', () => {
  const result=normalizeOutput('## Tasks\n- [x] Parent\n    - [x] Child\n\n        - [ ] Grandchild\n    - [ ] Sibling\n- [ ] Peer\n\n## Notes\n- Keep');
  assert.deepEqual(extractTasks(result).map(t=>[t.text,t.indent,t.done]),[['Parent',0,false],['Child',2,false],['Grandchild',4,false],['Sibling',2,false],['Peer',0,false]]);
  assert.match(SYSTEM_PROMPT,/subtasks/); assert.match(SYSTEM_PROMPT,/Never guess/);
});
test('task actions and parent breadcrumbs are escaped and accessible', () => {
  const html=renderTaskRow({noteId:'<id>',lineIndex:4,text:'<img onerror="evil">',parentText:'<script>',depth:2,priority:'P0'});
  assert.ok(!html.includes('<img')); assert.ok(!html.includes('<script>')); assert.ok(html.includes('aria-label="Complete'));
  for (const action of ['edit','subtask','archive','delete']) assert.ok(html.includes('data-task-action="'+action+'"'));
});
test('malformed metadata remains ordinary escaped text', () => {
  assert.equal(parseTaskLine('- [ ] Task <!-- task:{broken} -->').text,'Task <!-- task:{broken} -->');
  assert.equal(parseTaskLine('- [ ] Task <!-- task:null -->').text,'Task <!-- task:null -->');
});
test('metadata, direct entries, nested and archived tasks survive ZIP import', async () => {
  let doc=buildDirectDocument(id,'task',{text:'Parent',deadline:'2026-12-10'});
  doc=addSubtask(doc,at(doc,'Parent'),{text:'Child'});
  // Locate by text so this test also guards the portable document layout.
  doc=addSubtask(doc,at(doc,'Parent'),{text:'Second',priority:'P2'});
  doc=archiveTask(doc,at(doc,'Parent'));
  const files=await readZip(createZip([{name:'notes/'+id+'.md',data:doc}]));
  const plan=planImport(files,[]);
  assert.equal(plan.adds[0].doc,doc); assert.ok(isDirectEntry(plan.adds[0].doc));
  assert.equal(extractTasks(plan.adds[0].doc).filter(t=>t.archived).length,3);
});

test('subtree operations handle blank lines between nested tasks', () => {
  const doc='- [ ] Parent\n\n  - [ ] Child\n\n- [ ] Peer';
  assert.deepEqual(extractTasks(removeTask(doc,0)).map(t=>t.text),['Peer']);
  assert.equal(taskStats(archiveTask(doc,0)).todo,1);
});
test('AI metadata with Later priority is treated as later, not open', () => {
  const doc=normalizeOutput('## Tasks\n- [ ] Someday <!-- task:{"priority":"Later"} -->\n\n## Notes');
  assert.equal(taskStats(doc).later,1); assert.equal(taskStats(doc).todo,0);
});

test('raw Markdown checklists stay immutable and do not duplicate extracted tasks', () => {
  const raw=buildDocument(id,'- [ ] Original checklist');
  const doc=setProcessed(raw,'## Tasks\n- [ ] Extracted task\n\n## Notes');
  const line=at(doc,'Original checklist');
  assert.equal(extractTasks(doc)[0].readOnly,true); assert.equal(taskStats(doc).todo,1);
  for (const fn of [removeTask,archiveTask,updateTask,addSubtask]) assert.equal(fn(doc,line,{text:'changed'}),doc);
  const html=renderDocument(raw,{linkTasks:true});
  assert.ok(html.includes('disabled')); assert.ok(!html.includes('data-task-action'));
});
