
(() => {
  "use strict";
  const root = document.getElementById("wcProductivityRoot");
  if (!root) return;
  const state = { items: [], tab: "task", editingId: null, loaded: false, loading: false, ownerNumber: "" };
  const byId = id => document.getElementById(id);
  root.innerHTML = `
    <div class="wc-productivity-shell">
      <div class="wc-productivity-hero"><div><span class="wc-productivity-kicker">WORLDCALL / PERSONAL WORKSPACE</span><h2>Make room for what matters.</h2><p>Keep your tasks, notes and plans together. Your workspace is private to your WorldCall account.</p></div><div class="wc-productivity-stat"><span id="wcProdOpenCount">0</span><small>OPEN TASKS</small></div></div>
      <div class="wc-productivity-tabs" role="tablist" aria-label="Productivity sections"><button type="button" data-prod-tab="task" role="tab" aria-selected="true">✓ Tasks</button><button type="button" data-prod-tab="event" role="tab" aria-selected="false">▦ Calendar</button><button type="button" data-prod-tab="note" role="tab" aria-selected="false">▤ Notes</button></div>
      <div class="wc-productivity-grid">
        <section class="wc-productivity-editor"><div class="wc-productivity-section-title"><div><small id="wcProdFormEyebrow">TASK PLANNER</small><h3 id="wcProdFormTitle">Add a task</h3></div><button id="wcProdCancelEdit" type="button" class="wc-prod-quiet hidden">Cancel edit</button></div>
          <form id="wcProdForm"><label for="wcProdTitle">Title</label><input id="wcProdTitle" maxlength="120" placeholder="What needs to get done?" required><label for="wcProdBody">Details <span>(optional)</span></label><textarea id="wcProdBody" rows="4" maxlength="5000" placeholder="Add details, an agenda, or a thought to remember…"></textarea><label for="wcProdDue" id="wcProdDueLabel">Due date <span>(optional)</span></label><input id="wcProdDue" type="datetime-local"><button id="wcProdSave" class="wc-prod-primary" type="submit">Save task</button><p id="wcProdStatus" class="wc-prod-status" role="status" aria-live="polite">Your changes are saved to your WorldCall account.</p></form>
          <div class="wc-productivity-privacy"><b>Private by default</b><span>Only your signed-in account can load or change these items. They are not shared with contacts or meeting participants.</span></div>
        </section>
        <section class="wc-productivity-list-panel"><div class="wc-productivity-section-title"><div><small id="wcProdListEyebrow">YOUR TASKS</small><h3 id="wcProdListTitle">Tasks</h3></div><button id="wcProdRefresh" class="wc-prod-quiet" type="button">↻ Refresh</button></div><div class="wc-productivity-summary" id="wcProdSummary"></div><div id="wcProdList" class="wc-productivity-list" aria-live="polite"><p class="wc-prod-empty">Loading your workspace…</p></div></section>
      </div>
      <p class="wc-productivity-foot">Up to 200 items per account · Dates display in your device's local time · No activity tracking</p>
    </div>`;
  const tabs = [...root.querySelectorAll("[data-prod-tab]")];
  const form = byId("wcProdForm"), title = byId("wcProdTitle"), body = byId("wcProdBody"), due = byId("wcProdDue");
  const status = byId("wcProdStatus"), saveButton = byId("wcProdSave"), list = byId("wcProdList");
  const selectedItems = () => state.items.filter(item => item.kind === state.tab);
  const formatDate = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"}).format(date) : "Date unavailable"; };
  const toLocalInput = value => { const date = new Date(value); if(!Number.isFinite(date.getTime()))return ""; return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16); };
  const setStatus = (message,bad=false) => { status.textContent=message; status.dataset.state=bad?"error":"ok"; };

  function syncTab(){
    const c={
      task:{eyebrow:"TASK PLANNER",form:state.editingId?"Edit task":"Add a task",listEyebrow:"YOUR TASKS",list:"Tasks",placeholder:"What needs to get done?",body:"Add a checklist, details or next step…",save:state.editingId?"Update task":"Save task",due:"Due date"},
      event:{eyebrow:"CALENDAR PLANNER",form:state.editingId?"Edit event":"Schedule an event",listEyebrow:"YOUR SCHEDULE",list:"Calendar",placeholder:"What is happening?",body:"Add an agenda, place or details…",save:state.editingId?"Update event":"Schedule event",due:"Date and time"},
      note:{eyebrow:"QUICK NOTES",form:state.editingId?"Edit note":"Write a note",listEyebrow:"YOUR NOTES",list:"Notes",placeholder:"Give this note a title",body:"Write down an idea, meeting note or reminder…",save:state.editingId?"Update note":"Save note",due:"Reminder date"}
    }[state.tab];
    tabs.forEach(b=>b.setAttribute("aria-selected",String(b.dataset.prodTab===state.tab)));
    byId("wcProdFormEyebrow").textContent=c.eyebrow;byId("wcProdFormTitle").textContent=c.form;
    byId("wcProdListEyebrow").textContent=c.listEyebrow;byId("wcProdListTitle").textContent=c.list;
    title.placeholder=c.placeholder;body.placeholder=c.body;saveButton.textContent=c.save;
    byId("wcProdDueLabel").firstChild.textContent=c.due+" ";
    byId("wcProdCancelEdit").classList.toggle("hidden",!state.editingId);
    renderList();
  }

  function renderList(){
    const current=selectedItems();
    list.replaceChildren();
    const open=state.items.filter(i=>i.kind==="task"&&!i.completed).length;
    const done=state.items.filter(i=>i.kind==="task"&&i.completed).length;
    byId("wcProdOpenCount").textContent=String(open);
    byId("wcProdSummary").textContent=state.tab==="task"?open+" open · "+done+" completed":current.length+" "+(state.tab==="event"?"scheduled item(s)":"saved note(s)");
    if(state.loading&&!state.loaded){list.textContent="Loading your workspace…";return;}
    if(!current.length){const empty=document.createElement("div");empty.className="wc-prod-empty-card";const h=document.createElement("b"),p=document.createElement("span");h.textContent=state.tab==="task"?"Nothing on your list yet.":state.tab==="event"?"Your calendar is clear.":"Your notes start here.";p.textContent=state.tab==="task"?"Add your first task using the form.":state.tab==="event"?"Schedule a plan, study session or meeting.":"Save ideas and meeting notes in your private workspace.";empty.append(h,p);list.append(empty);return;}
    current.forEach(item=>{
      const card=document.createElement("article");card.className="wc-prod-item"+(item.completed?" is-complete":"");
      const heading=document.createElement("div");heading.className="wc-prod-item-heading";
      const name=document.createElement("b");name.textContent=item.title;
      const meta=document.createElement("small");meta.textContent=item.dueAt?formatDate(item.dueAt):item.kind==="task"?"No due date":item.kind==="event"?"No date selected":"Saved note";
      heading.append(name,meta);const details=document.createElement("p");details.textContent=item.body||"No extra details.";card.append(heading,details);
      const actions=document.createElement("div");actions.className="wc-prod-item-actions";
      if(item.kind==="task"){const toggle=document.createElement("button");toggle.type="button";toggle.className="wc-prod-quiet";toggle.textContent=item.completed?"↶ Reopen":"✓ Complete";toggle.onclick=()=>saveItem({...item,completed:!item.completed},true);actions.append(toggle);}
      const edit=document.createElement("button");edit.type="button";edit.className="wc-prod-quiet";edit.textContent="Edit";edit.onclick=()=>beginEdit(item);
      const remove=document.createElement("button");remove.type="button";remove.className="wc-prod-delete";remove.textContent="Delete";remove.onclick=()=>{if(window.confirm("Delete this item from your WorldCall workspace?"))removeItem(item.id);};
      actions.append(edit,remove);card.append(actions);list.append(card);
    });
  }

  function beginEdit(item){state.editingId=item.id;state.tab=item.kind;syncTab();title.value=item.title;body.value=item.body||"";due.value=item.dueAt?toLocalInput(item.dueAt):"";setStatus("Editing this item. Save your changes when ready.");title.focus();}
  function clearEditor(){state.editingId=null;form.reset();syncTab();}
  function emit(event,payload,callback){
    if(!socket||!socket.connected){callback(new Error("WorldCall is offline. Reconnect before saving."));return;}
    socket.timeout(12000).emit(event,payload,(error,result)=>callback(error,result));
  }
  function loadItems(){
    const currentOwner=String(me?.number||"");
    if(state.ownerNumber!==currentOwner){state.ownerNumber=currentOwner;state.items=[];state.loaded=false;state.editingId=null;}
    if(!me||!me.number){setStatus("Sign in to load your private productivity workspace.",true);list.textContent="Sign in to view your items.";return;}
    state.loading=true;renderList();
    const requestedOwner=currentOwner;
    emit("productivity:load",{},(error,result)=>{
      state.loading=false;
      if(String(me?.number||"")!==requestedOwner){state.items=[];state.loaded=false;state.ownerNumber=String(me?.number||"");if(me?.number)loadItems();return;}
      if(error||!result||!result.ok){setStatus(result&&result.error||"Could not load your workspace. Try refreshing.",true);list.textContent=result&&result.error||"Your items could not be loaded.";return;}
      state.items=Array.isArray(result.items)?result.items:[];state.loaded=true;setStatus("Synced with your WorldCall account.");renderList();
    });
  }
  function saveItem(item,silent=false){
    const dueAt=item.dueAt!==undefined?item.dueAt:(due.value?new Date(due.value).toISOString():null);
    const payload={id:item.id||state.editingId||undefined,kind:item.kind||state.tab,title:item.title!==undefined?item.title:title.value.trim(),body:item.body!==undefined?item.body:body.value.trim(),dueAt,completed:item.completed===true};
    if(!payload.title)return setStatus("Add a title before saving.",true);
    saveButton.disabled=true;
    emit("productivity:save",payload,(error,result)=>{
      saveButton.disabled=false;
      if(error||!result||!result.ok){setStatus(result&&result.error||"The item could not be saved. Try again.",true);return;}
      const saved=result.item,index=state.items.findIndex(x=>x.id===saved.id);
      if(index>=0)state.items[index]=saved;else state.items.unshift(saved);
      if(!silent)clearEditor();
      setStatus(silent?"Task status updated.":"Saved to your WorldCall account.");renderList();
    });
  }
  function removeItem(id){
    emit("productivity:delete",{id},(error,result)=>{
      if(error||!result||!result.ok){setStatus(result&&result.error||"That item could not be deleted.",true);return;}
      state.items=state.items.filter(x=>x.id!==id);if(state.editingId===id)clearEditor();setStatus("Item deleted.");renderList();
    });
  }
  tabs.forEach(button=>button.addEventListener("click",()=>{state.tab=button.dataset.prodTab;state.editingId=null;form.reset();syncTab();if(!state.loaded)loadItems();}));
  form.addEventListener("submit",event=>{event.preventDefault();saveItem({id:state.editingId,kind:state.tab,title:title.value.trim(),body:body.value.trim(),dueAt:due.value?new Date(due.value).toISOString():null,completed:false});});
  byId("wcProdCancelEdit").addEventListener("click",()=>{clearEditor();setStatus("Edit cancelled.");});
  byId("wcProdRefresh").addEventListener("click",loadItems);
  window.addEventListener("worldcall:authenticated",()=>{const current=String(me?.number||"");if(state.ownerNumber!==current){state.ownerNumber=current;state.items=[];state.loaded=false;state.editingId=null;}const page=root.closest('[data-category="productivity"]');if(page&&!page.hidden&&!state.loading)loadItems();});
  document.addEventListener("click",event=>{const nav=event.target.closest('.wc-nav-menu [data-category="productivity"]');if(nav&&!state.loading&&(state.ownerNumber!==String(me?.number||"")||!state.loaded))loadItems();});
  socket.on("connect",()=>{const page=root.closest('[data-category="productivity"]');if(page&&!page.hidden)loadItems();});
  syncTab();
})();