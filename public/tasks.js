/* ===== TARVIS TASKS / MISSION CONTROL ===== */
(() => {
  const $ = (id) => document.getElementById(id);
  const view = $("tasks-view");
  const nav = $("tasks-nav-button");
  if (!view || !nav) return;

  const list = $("tasks-list");
  const editor = $("task-editor");
  const form = $("task-form");
  const titleInput = $("task-title");
  const descriptionInput = $("task-description");
  const deadlineInput = $("task-deadline");
  const priorityInput = $("task-priority");
  const searchInput = $("tasks-search");
  const filterButtons = [...document.querySelectorAll(".tasks-filter")];
  const XP_VALUES = { normal: 10, medium: 25, important: 50, major: 100 };
  const LEVEL_NAMES = ["INITIATE", "OPERATIVE", "SPECIALIST", "VANGUARD", "COMMANDER", "ARCHITECT"];
  let tasks = [];
  let selectedFilter = "all";
  let editingId = null;
  let loadedUid = null;
  let profile = { xp: 0 };
  let saving = false;

  const taskCollection = () => db.collection("users").doc(auth.currentUser.uid).collection("tasks");
  const profileRef = () => db.collection("users").doc(auth.currentUser.uid).collection("productivity").doc("profile");
  const transactions = () => db.collection("users").doc(auth.currentUser.uid).collection("xpTransactions");

  function timestampDate(value) {
    if (!value) return null;
    if (value.toDate) return value.toDate();
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatDate(value) {
    const date = timestampDate(value);
    return date ? date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—";
  }

  function deadlineDate(task) {
    return task.dueAt ? new Date(task.dueAt) : null;
  }

  function isOverdue(task) {
    const due = deadlineDate(task);
    return !task.completed && due && due.getTime() < Date.now();
  }

  function setFeedback(message, error = false) {
    const node = $("tasks-feedback");
    node.textContent = message || "";
    node.classList.toggle("is-error", Boolean(error));
  }

  function setEditor(open) {
    editor.hidden = !open;
    if (open) {
      editor.scrollIntoView({ behavior: "smooth", block: "nearest" });
      titleInput.focus();
    }
  }

  function resetEditor() {
    editingId = null;
    form.reset();
    $("task-editor-title").textContent = "Create a task";
    $("task-save-button").textContent = "SAVE TASK";
    $("task-form-status").textContent = "";
  }

  function openCreateEditor() {
    resetEditor();
    setEditor(true);
  }

  function openEditEditor(task) {
    editingId = task.id;
    titleInput.value = task.title || "";
    descriptionInput.value = task.description || "";
    priorityInput.value = task.priority || "normal";
    if (task.dueAt) {
      const due = new Date(task.dueAt);
      deadlineInput.value = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    } else deadlineInput.value = "";
    $("task-editor-title").textContent = "Edit task";
    $("task-save-button").textContent = "SAVE CHANGES";
    $("task-form-status").textContent = "Created " + formatDate(task.createdAt);
    setEditor(true);
  }

  function updateStats() {
    const total = tasks.length;
    const completed = tasks.filter(task => task.completed).length;
    const active = total - completed;
    const percent = total ? Math.round(completed / total * 100) : 0;
    $("tasks-total").textContent = total;
    $("tasks-active").textContent = active;
    $("tasks-completed").textContent = completed;
    $("tasks-percent").textContent = percent + "%";
    $("tasks-progress-fill").style.width = percent + "%";

    const xp = Number(profile.xp || 0);
    const level = Math.floor(xp / 500) + 1;
    const withinLevel = xp % 500;
    const name = LEVEL_NAMES[Math.min(level - 1, LEVEL_NAMES.length - 1)] || "LEGEND";
    $("tasks-level-name").textContent = "LEVEL " + String(level).padStart(2, "0") + " · " + name;
    $("tasks-xp-count").textContent = withinLevel + " / 500 XP";
    $("tasks-xp-fill").style.width = (withinLevel / 500 * 100) + "%";
    $("tasks-xp-next").textContent = (500 - withinLevel) + " XP to next level";
    $("tasks-xp-total").textContent = xp.toLocaleString() + " lifetime XP";
  }

  function createTaskElement(task) {
    const card = document.createElement("article");
    card.className = "task-card" + (task.completed ? " is-completed" : "");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "task-check";
    checkbox.checked = Boolean(task.completed);
    checkbox.setAttribute("aria-label", task.completed ? "Reopen task" : "Complete task");
    checkbox.addEventListener("change", () => toggleTask(task));

    const main = document.createElement("div");
    main.className = "task-card-main";
    const title = document.createElement("div");
    title.className = "task-card-title";
    title.textContent = task.title || "Untitled task";
    main.appendChild(title);

    if (task.description) {
      const description = document.createElement("div");
      description.className = "task-card-description";
      description.textContent = task.description;
      main.appendChild(description);
    }

    const meta = document.createElement("div");
    meta.className = "task-card-meta";
    const created = document.createElement("span");
    created.textContent = "Created · " + formatDate(task.createdAt);
    meta.appendChild(created);

    const due = deadlineDate(task);
    if (due) {
      const deadline = document.createElement("span");
      deadline.className = "task-chip " + (isOverdue(task) ? "is-overdue" : (!task.completed && due.toDateString() === new Date().toDateString() ? "is-due" : ""));
      deadline.textContent = (isOverdue(task) ? "OVERDUE · " : "DUE · ") + due.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
      meta.appendChild(deadline);
    }

    const priority = document.createElement("span");
    priority.className = "task-chip";
    priority.textContent = (task.priority || "normal").toUpperCase() + " · " + (XP_VALUES[task.priority] || 10) + " XP";
    meta.appendChild(priority);

    if (task.completed) {
      const done = document.createElement("span");
      done.className = "task-chip is-done";
      done.textContent = "COMPLETED · " + formatDate(task.completedAt);
      meta.appendChild(done);
    } else if (task.lastCompletedAt) {
      const lastDone = document.createElement("span");
      lastDone.className = "task-chip";
      lastDone.textContent = "LAST COMPLETED · " + formatDate(task.lastCompletedAt);
      meta.appendChild(lastDone);
    }
    main.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "task-card-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.title = "Edit task";
    edit.setAttribute("aria-label", "Edit " + task.title);
    edit.textContent = "✎";
    edit.addEventListener("click", () => openEditEditor(task));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.title = "Delete task";
    remove.setAttribute("aria-label", "Delete " + task.title);
    remove.textContent = "×";
    remove.addEventListener("click", () => deleteTask(task));
    actions.append(edit, remove);
    card.append(checkbox, main, actions);
    return card;
  }

  function renderTasks() {
    const query = String(searchInput.value || "").trim().toLowerCase();
    const filtered = tasks.filter(task => {
      if (selectedFilter === "active" && task.completed) return false;
      if (selectedFilter === "completed" && !task.completed) return false;
      if (selectedFilter === "overdue" && !isOverdue(task)) return false;
      return !query || (task.title || "").toLowerCase().includes(query) || (task.description || "").toLowerCase().includes(query);
    }).sort((a, b) => {
      if (a.completed !== b.completed) return Number(a.completed) - Number(b.completed);
      const ad = deadlineDate(a)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bd = deadlineDate(b)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      if (ad !== bd) return ad - bd;
      return (timestampDate(b.createdAt)?.getTime() || 0) - (timestampDate(a.createdAt)?.getTime() || 0);
    });

    list.innerHTML = "";
    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "tasks-empty";
      empty.textContent = query ? "No missions match your search." : selectedFilter === "completed" ? "No completed missions yet. Your next win is waiting." : selectedFilter === "overdue" ? "No overdue tasks. You're on track." : "No tasks yet. Create your first mission to get started.";
      list.appendChild(empty);
    } else filtered.forEach(task => list.appendChild(createTaskElement(task)));
    updateStats();
  }

  async function loadTasks(force = false) {
    if (!auth.currentUser || !tarvisPermissions?.owner) return;
    if (!force && loadedUid === auth.currentUser.uid) return;
    list.innerHTML = '<div class="tasks-empty">Synchronising your missions...</div>';
    try {
      const [snapshot, profileSnapshot] = await Promise.all([
        taskCollection().orderBy("createdAt", "desc").get(),
        profileRef().get()
      ]);
      tasks = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      profile = profileSnapshot.exists ? profileSnapshot.data() : { xp: 0 };
      loadedUid = auth.currentUser.uid;
      renderTasks();
    } catch (error) {
      console.error("Tasks load error:", error);
      list.innerHTML = '<div class="tasks-empty">Could not load tasks. Check your connection and permissions.</div>';
      setFeedback(error.message || "Task loading failed.", true);
    }
  }

  async function saveTask(event) {
    event.preventDefault();
    if (saving || !auth.currentUser || !tarvisPermissions?.owner) return;
    const title = titleInput.value.trim();
    if (!title) return;
    saving = true;
    $("task-save-button").disabled = true;
    $("task-form-status").textContent = "Saving...";
    const dueValue = deadlineInput.value;
    const payload = {
      title,
      description: descriptionInput.value.trim(),
      priority: XP_VALUES[priorityInput.value] ? priorityInput.value : "normal",
      dueAt: dueValue ? new Date(dueValue).toISOString() : null,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    try {
      if (editingId) {
        const ref = taskCollection().doc(editingId);
        await ref.update(payload);
        const index = tasks.findIndex(task => task.id === editingId);
        if (index >= 0) tasks[index] = { ...tasks[index], ...payload, updatedAt: new Date() };
        setFeedback("Mission updated.");
      } else {
        const now = firebase.firestore.Timestamp.now();
        const ref = await taskCollection().add({
          ...payload,
          completed: false,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
          xpAwarded: false,
          xpValue: XP_VALUES[payload.priority],
          createdBy: auth.currentUser.uid
        });
        tasks.unshift({ id: ref.id, ...payload, completed: false, completedAt: null, createdAt: now, updatedAt: now, xpAwarded: false, xpValue: XP_VALUES[payload.priority] });
        setFeedback("Mission created.");
      }
      renderTasks();
      resetEditor();
      setEditor(false);
    } catch (error) {
      console.error("Task save error:", error);
      $("task-form-status").textContent = "Save failed: " + error.message;
    } finally {
      saving = false;
      $("task-save-button").disabled = false;
    }
  }

  async function toggleTask(task) {
    if (saving || !auth.currentUser) return;
    saving = true;
    try {
      const ref = taskCollection().doc(task.id);
      if (!task.completed) {
        let xpGranted = false;
        const awardRef = transactions().doc(task.id);
        const profRef = profileRef();
        const xp = XP_VALUES[task.priority] || 10;
        await db.runTransaction(async transaction => {
          const [taskSnap, awardSnap, profileSnap] = await Promise.all([
            transaction.get(ref), transaction.get(awardRef), transaction.get(profRef)
          ]);
          if (!taskSnap.exists) throw new Error("This task no longer exists.");
          const current = taskSnap.data();
          if (current.completed) return;
          const alreadyAwarded = awardSnap.exists;
          const currentXp = Number(profileSnap.exists ? profileSnap.data().xp || 0 : 0);
          transaction.update(ref, {
            completed: true,
            completedAt: firebase.firestore.FieldValue.serverTimestamp(),
            lastCompletedAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            xpAwarded: true
          });
          if (!alreadyAwarded) {
            xpGranted = true;
            transaction.set(awardRef, { taskId: task.id, xp, awardedAt: firebase.firestore.FieldValue.serverTimestamp() });
            transaction.set(profRef, { xp: currentXp + xp, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
          }
        });
        setFeedback(xpGranted ? "Mission completed · +" + xp + " XP" : "Mission completed · XP already awarded");
      } else {
        await ref.update({
          completed: false,
          completedAt: null,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        setFeedback("Mission reopened. Your earned XP remains yours.");
      }
      await loadTasks(true);
    } catch (error) {
      console.error("Task completion error:", error);
      setFeedback("Could not update task: " + error.message, true);
      await loadTasks(true);
    } finally {
      saving = false;
    }
  }

  async function deleteTask(task) {
    if (!window.confirm('Delete "' + task.title + '"?')) return;
    try {
      await taskCollection().doc(task.id).delete();
      tasks = tasks.filter(item => item.id !== task.id);
      renderTasks();
      setFeedback("Mission deleted.");
    } catch (error) {
      console.error("Task delete error:", error);
      setFeedback("Could not delete task: " + error.message, true);
    }
  }

  function showTasks() {
    if (!tarvisPermissions?.owner) return;
    if (typeof stopCodyLogPolling === "function") stopCodyLogPolling();
    const ids = ["chat-view", "tarvis-log-view", "notes-view", "settings-view"];
    ids.forEach(id => { const node = $(id); if (node) node.style.display = "none"; });
    const globalTopbar = document.querySelector(".main-content > .topbar");
    if (globalTopbar) globalTopbar.style.display = "none";
    const dashboard = document.querySelector(".dashboard");
    if (dashboard) dashboard.style.display = "none";
    view.style.display = "flex";
    document.querySelectorAll(".nav-button").forEach(button => button.classList.remove("active"));
    nav.classList.add("active");
    loadTasks();
  }

  // Existing navigation handlers do not know about the new view. Hide it before
  // their target handlers run, while leaving their normal behaviour untouched.
  ["home-nav-button", "chat-nav-button", "tarvis-log-nav-button", "notes-nav-button", "settings-nav-button"].forEach(id => {
    $(id)?.addEventListener("click", () => {
      view.style.display = "none";
      nav.classList.remove("active");
      const globalTopbar = document.querySelector(".main-content > .topbar");
      if (globalTopbar) globalTopbar.style.display = "";
    }, true);
  });

  nav.addEventListener("click", showTasks);
  $("task-create-button").addEventListener("click", openCreateEditor);
  $("task-editor-close").addEventListener("click", () => { resetEditor(); setEditor(false); });
  $("task-cancel-button").addEventListener("click", () => { resetEditor(); setEditor(false); });
  form.addEventListener("submit", saveTask);
  searchInput.addEventListener("input", renderTasks);
  filterButtons.forEach(button => button.addEventListener("click", () => {
    selectedFilter = button.dataset.filter;
    filterButtons.forEach(item => item.classList.toggle("active", item === button));
    renderTasks();
  }));

  auth.onAuthStateChanged(async user => {
    if (!user) {
      tasks = [];
      profile = { xp: 0 };
      loadedUid = null;
      nav.style.display = "none";
      if (view.style.display !== "none") view.style.display = "none";
      return;
    }
    try {
      if (!tarvisPermissions) await loadPermissions(user);
      if (tarvisPermissions?.owner) {
        nav.style.display = "flex";
        await loadTasks(true);
      } else {
        nav.style.display = "none";
      }
    } catch (error) {
      console.error("Tasks permission check failed:", error);
      nav.style.display = "none";
    }
  });

  window.addEventListener("tarvis-signed-out", () => {
    tasks = [];
    profile = { xp: 0 };
    loadedUid = null;
    renderTasks();
  });
})();
