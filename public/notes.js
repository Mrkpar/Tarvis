/* ===== TARVIS NOTES ===== */

const notesNavButton = document.getElementById("notes-nav-button");
const notesView = document.getElementById("notes-view");
const notesList = document.getElementById("notes-list");
const notesSearchInput = document.getElementById("notes-search");
const newNoteButton = document.getElementById("new-note-button");
const saveNoteButton = document.getElementById("save-note-button");
const deleteNoteButton = document.getElementById("delete-note-button");
const noteTitleInput = document.getElementById("note-title");
const noteContentInput = document.getElementById("note-content");
const noteSaveStatus = document.getElementById("note-save-status");
const noteWordCount = document.getElementById("note-word-count");

let notes = [];
let selectedNoteId = null;
let noteSaveTimer = null;
let notesLoaded = false;

function notesAreAvailable() {
  return Boolean(tarvisPermissions?.owner);
}

function setNoteStatus(message, state = "") {
  if (!noteSaveStatus) return;
  noteSaveStatus.textContent = message;
  noteSaveStatus.className = "notes-save-status" + (state ? " is-" + state : "");
}

function updateNoteMeta() {
  if (!noteWordCount || !noteContentInput) return;
  const text = noteContentInput.value.trim();
  const words = text ? text.split(/\s+/).length : 0;
  noteWordCount.textContent = words + (words === 1 ? " word" : " words");
}

function formatNoteDate(timestamp) {
  if (!timestamp) return "";
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short"
  });
}

function getNoteTitle(note) {
  return String(note.title || "").trim() || "Untitled note";
}

function getNotePreview(note) {
  const text = String(note.content || "").replace(/\s+/g, " ").trim();
  return text || "Empty note";
}

function renderNotesList() {
  if (!notesList) return;

  const query = String(notesSearchInput?.value || "").trim().toLowerCase();
  const filtered = notes.filter(note => {
    if (!query) return true;
    return getNoteTitle(note).toLowerCase().includes(query)
      || String(note.content || "").toLowerCase().includes(query);
  });

  notesList.innerHTML = "";

  if (!filtered.length) {
    const empty = document.createElement("div");
    empty.className = "notes-list-empty";
    empty.textContent = query ? "No notes found." : "No notes yet.";
    notesList.appendChild(empty);
    return;
  }

  filtered.forEach(note => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "notes-list-item" + (note.id === selectedNoteId ? " active" : "");

    const title = document.createElement("div");
    title.className = "notes-list-title";
    title.textContent = getNoteTitle(note);

    const preview = document.createElement("div");
    preview.className = "notes-list-preview";
    preview.textContent = getNotePreview(note);

    const date = document.createElement("div");
    date.className = "notes-list-date";
    date.textContent = formatNoteDate(note.updatedAt || note.createdAt);

    item.append(title, preview, date);
    item.addEventListener("click", () => selectNote(note.id));
    notesList.appendChild(item);
  });
}

function renderSelectedNote() {
  const note = notes.find(item => item.id === selectedNoteId);

  if (!note) {
    if (noteTitleInput) noteTitleInput.value = "";
    if (noteContentInput) noteContentInput.value = "";
    if (deleteNoteButton) deleteNoteButton.disabled = true;
    if (saveNoteButton) saveNoteButton.disabled = true;
    setNoteStatus("Select a note or create a new one.");
    updateNoteMeta();
    return;
  }

  if (noteTitleInput) noteTitleInput.value = note.title || "";
  if (noteContentInput) noteContentInput.value = note.content || "";
  if (deleteNoteButton) deleteNoteButton.disabled = false;
  if (saveNoteButton) saveNoteButton.disabled = false;
  setNoteStatus("Saved");
  updateNoteMeta();
}

async function loadNotes() {
  if (!notesAreAvailable() || !auth.currentUser || !notesList) return;

  try {
    setNoteStatus("Loading notes...");
    const snapshot = await db.collection("notes")
      .orderBy("updatedAt", "desc")
      .get();

    notes = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));

    notesLoaded = true;

    if (selectedNoteId && !notes.some(note => note.id === selectedNoteId)) {
      selectedNoteId = null;
    }

    if (!selectedNoteId && notes.length) {
      selectedNoteId = notes[0].id;
    }

    renderNotesList();
    renderSelectedNote();
  } catch (error) {
    console.error("Notes load error:", error);
    setNoteStatus("Could not load notes.", "error");
  }
}

async function saveCurrentNote() {
  if (!notesAreAvailable() || !auth.currentUser || !selectedNoteId) return;

  const note = notes.find(item => item.id === selectedNoteId);
  if (!note) return;

  const title = noteTitleInput?.value.trim() || "";
  const content = noteContentInput?.value || "";

  try {
    if (saveNoteButton) saveNoteButton.disabled = true;
    setNoteStatus("Saving...");

    await db.collection("notes").doc(selectedNoteId).set({
      title,
      content,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

    note.title = title;
    note.content = content;
    note.updatedAt = new Date();

    renderNotesList();
    setNoteStatus("Saved", "success");
  } catch (error) {
    console.error("Notes save error:", error);
    setNoteStatus("Save failed.", "error");
  } finally {
    if (saveNoteButton) saveNoteButton.disabled = false;
  }
}

function scheduleNoteSave() {
  updateNoteMeta();
  if (!selectedNoteId || !notesAreAvailable()) return;

  setNoteStatus("Unsaved changes", "unsaved");
  clearTimeout(noteSaveTimer);
  noteSaveTimer = setTimeout(saveCurrentNote, 900);
}

async function createNewNote() {
  if (!notesAreAvailable() || !auth.currentUser) return;

  try {
    if (newNoteButton) newNoteButton.disabled = true;
    setNoteStatus("Creating note...");

    const now = firebase.firestore.Timestamp.now();
    const docRef = await db.collection("notes").add({
      title: "Untitled note",
      content: "",
      createdAt: now,
      updatedAt: now,
      createdBy: auth.currentUser.uid
    });

    notes.unshift({
      id: docRef.id,
      title: "Untitled note",
      content: "",
      createdAt: now,
      updatedAt: now,
      createdBy: auth.currentUser.uid
    });

    selectedNoteId = docRef.id;
    renderNotesList();
    renderSelectedNote();

    noteTitleInput?.focus();
    noteTitleInput?.select();
  } catch (error) {
    console.error("Notes create error:", error);
    setNoteStatus("Could not create note.", "error");
  } finally {
    if (newNoteButton) newNoteButton.disabled = false;
  }
}

async function deleteCurrentNote() {
  if (!notesAreAvailable() || !auth.currentUser || !selectedNoteId) return;

  const note = notes.find(item => item.id === selectedNoteId);
  if (!note) return;

  if (!window.confirm('Delete "' + getNoteTitle(note) + '"?')) return;

  try {
    if (deleteNoteButton) deleteNoteButton.disabled = true;
    setNoteStatus("Deleting...");

    await db.collection("notes").doc(selectedNoteId).delete();

    notes = notes.filter(item => item.id !== selectedNoteId);
    selectedNoteId = notes[0]?.id || null;

    renderNotesList();
    renderSelectedNote();
  } catch (error) {
    console.error("Notes delete error:", error);
    setNoteStatus("Delete failed.", "error");
    if (deleteNoteButton) deleteNoteButton.disabled = false;
  }
}

function selectNote(noteId) {
  if (noteId === selectedNoteId) return;
  clearTimeout(noteSaveTimer);
  selectedNoteId = noteId;
  renderNotesList();
  renderSelectedNote();
}

function showNotes() {
  if (!notesAreAvailable()) return;
  const musicStudioView = document.getElementById("music-studio-view");
  const musicStudioNavButton = document.getElementById("music-studio-nav-button");
  if (musicStudioView) musicStudioView.style.display = "none";
  musicStudioNavButton?.classList.remove("active");

  if (homeView) homeView.style.display = "none";
  if (chatView) chatView.style.display = "none";
  if (codyLogView) codyLogView.style.display = "none";
  if (settingsView) settingsView.style.display = "none";
  if (notesView) notesView.style.display = "flex";

  homeNavButton?.classList.remove("active");
  chatNavButton?.classList.remove("active");
  codyLogNavButton?.classList.remove("active");
  settingsNavButton?.classList.remove("active");
  notesNavButton?.classList.add("active");

  if (!notesLoaded) loadNotes();
}

function resetNotesForSignedOutUser() {
  clearTimeout(noteSaveTimer);
  notes = [];
  selectedNoteId = null;
  notesLoaded = false;
}

notesNavButton?.addEventListener("click", showNotes);
newNoteButton?.addEventListener("click", createNewNote);
saveNoteButton?.addEventListener("click", saveCurrentNote);
deleteNoteButton?.addEventListener("click", deleteCurrentNote);
notesSearchInput?.addEventListener("input", renderNotesList);
noteTitleInput?.addEventListener("input", scheduleNoteSave);
noteContentInput?.addEventListener("input", scheduleNoteSave);

document.addEventListener("keydown", event => {
  if (!notesView || notesView.style.display === "none") return;

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    saveCurrentNote();
  }
});

window.addEventListener("tarvis-permissions-ready", () => {
  if (!notesAreAvailable()) {
    if (notesNavButton) notesNavButton.style.display = "none";
    return;
  }
  if (notesNavButton) notesNavButton.style.display = "flex";
});

window.addEventListener("tarvis-signed-out", resetNotesForSignedOutUser);
