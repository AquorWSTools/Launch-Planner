import { initializeApp } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-app.js";
import {
  getFirestore, collection, doc, setDoc, deleteDoc, getDoc, getDocs, onSnapshot, query, where,
} from "https://www.gstatic.com/firebasejs/12.17.1/firebase-firestore.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut as fbSignOut,
} from "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyDadOhuwtxESLhaF8f_tAGzKsUkSUn35qE",
  authDomain: "launch-planner-ed4d7.firebaseapp.com",
  projectId: "launch-planner-ed4d7",
  storageBucket: "launch-planner-ed4d7.firebasestorage.app",
  messagingSenderId: "1009684230876",
  appId: "1:1009684230876:web:e1ea936486e00c325dba19",
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const COLLECTION = "projects";

export function watchAuth(callback) {
  return onAuthStateChanged(auth, (user) => callback(user));
}

export async function signIn(email, password) {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export function signOut() {
  return fbSignOut(auth);
}

// Short-lived proof of who is signed in, sent to the Slack bridge so it only works for the team.
export async function getIdToken() {
  return auth.currentUser ? auth.currentUser.getIdToken() : null;
}

// Firestore rejects `undefined` fields and can't store class instances -
// round-trip through JSON to get a plain, sanitized object.
function sanitize(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function watchProjects(callback, onError) {
  return onSnapshot(
    collection(db, COLLECTION),
    (snap) => callback(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    onError
  );
}

export async function getAllProjectsOnce() {
  const snap = await getDocs(collection(db, COLLECTION));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function getProject(id) {
  const snap = await getDoc(doc(db, COLLECTION, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

function who() {
  return String((auth.currentUser && auth.currentUser.email) || "").toLowerCase();
}

// Version history: before a project is replaced, the version being replaced is copied into "history".
// Quick repeat saves by the same person (ticking tasks) share one copy unless the caller asks for its own.
const HISTORY_KEEP = 20;
const HISTORY_QUIET_MS = 5 * 60 * 1000;
const TRASH_DAYS = 30;

async function keepHistory(id, cur, always) {
  try {
    const snap = await getDocs(query(collection(db, "history"), where("projectId", "==", id)));
    const list = snap.docs.map((d) => ({ hid: d.id, at: d.data().at || "", by: d.data().by || "" })).sort((x, y) => (x.at < y.at ? 1 : -1));
    const me = who();
    const now = Date.now();
    if (!always && list[0] && list[0].by === me && now - new Date(list[0].at).getTime() < HISTORY_QUIET_MS) return;
    await setDoc(doc(db, "history", id + "__" + now.toString(36)), {
      projectId: id, at: new Date(now).toISOString(), by: me,
      savedAt: cur.updatedAt || "", savedBy: cur.updatedBy || "", name: cur.name || "", project: cur,
    });
    await Promise.all(list.slice(HISTORY_KEEP - 1).map((h) => deleteDoc(doc(db, "history", h.hid))));
  } catch (e) {
    console.warn("Version history skipped", e);
  }
}

// opts.base: the updatedAt the caller loaded. If the saved project has moved on since, the save stops with
//   an error whose code is "lp-conflict" (error.current holds the newer version) unless opts.force is set.
// opts.snapshot: always keep a history copy of the version being replaced.
export async function saveProject(entry, opts) {
  const o = opts || {};
  const { id, ...rest } = sanitize(entry);
  const ref = doc(db, COLLECTION, id);
  let cur = null;
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) cur = snap.data();
  } catch (e) {
    console.warn("Could not check the saved version first", e);
  }
  if (cur) {
    // Warn only when the newer save came from someone else. Your own earlier save (another tab, a ticked task) goes through.
    const mine = !!who() && String(cur.updatedBy || "").toLowerCase() === who();
    if (o.base !== undefined && !o.force && !mine && (cur.updatedAt || "") !== (o.base || "")) {
      const err = new Error("This project was changed by someone else.");
      err.code = "lp-conflict";
      err.current = { id, ...cur };
      throw err;
    }
    await keepHistory(id, cur, !!o.snapshot);
  }
  rest.updatedBy = who() || rest.updatedBy || "";
  await setDoc(ref, rest);
}

export async function getHistory(id) {
  const snap = await getDocs(query(collection(db, "history"), where("projectId", "==", id)));
  return snap.docs.map((d) => ({ hid: d.id, ...d.data() })).sort((x, y) => (x.at < y.at ? 1 : -1));
}

// Puts an earlier version back. The version it replaces is kept in history, so a restore can be undone.
export async function restoreVersion(hid) {
  const snap = await getDoc(doc(db, "history", hid));
  if (!snap.exists()) throw new Error("That version is no longer available.");
  const h = snap.data();
  await saveProject({ ...h.project, id: h.projectId, updatedAt: new Date().toISOString() }, { force: true, snapshot: true });
}

// Deleting moves the project to "trash" for 30 days. If the trash cannot be written (its database rule is
// missing) the error code is "lp-no-trash" and nothing is deleted; pass { permanent: true } to delete anyway.
export async function deleteProject(id, opts) {
  const ref = doc(db, COLLECTION, id);
  if (!(opts && opts.permanent)) {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      try {
        await setDoc(doc(db, "trash", id), { deletedAt: new Date().toISOString(), deletedBy: who(), name: snap.data().name || "", project: snap.data() });
      } catch (e) {
        const err = new Error("Recently Deleted is not available.");
        err.code = "lp-no-trash";
        throw err;
      }
    }
  }
  await deleteDoc(ref);
}

export function watchTrash(callback, onError) {
  return onSnapshot(
    collection(db, "trash"),
    (snap) => {
      const cutoff = Date.now() - TRASH_DAYS * 86400000;
      const list = [];
      snap.docs.forEach((d) => {
        const v = { id: d.id, ...d.data() };
        if (v.deletedAt && new Date(v.deletedAt).getTime() < cutoff) deleteDoc(doc(db, "trash", d.id)).catch(() => {});
        else list.push(v);
      });
      callback(list.sort((x, y) => ((x.deletedAt || "") < (y.deletedAt || "") ? 1 : -1)));
    },
    onError
  );
}

export async function restoreDeleted(id) {
  const snap = await getDoc(doc(db, "trash", id));
  if (!snap.exists()) throw new Error("That project is no longer in Recently Deleted.");
  await setDoc(doc(db, COLLECTION, id), snap.data().project);
  await deleteDoc(doc(db, "trash", id));
}

// Everything needed to rebuild the projects by hand: every project plus anything in Recently Deleted.
export async function getBackup() {
  const projects = await getAllProjectsOnce();
  let deleted = [];
  try {
    const snap = await getDocs(collection(db, "trash"));
    deleted = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (e) {}
  return { app: "Launch Planner", savedAt: new Date().toISOString(), projects, recentlyDeleted: deleted };
}

// Profiles: one document per person, keyed by their sign-in email (lowercase).
// Holds the display name and a small photo they chose for themselves.
export function watchProfiles(callback, onError) {
  return onSnapshot(
    collection(db, "profiles"),
    (snap) => callback(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    onError
  );
}

// Merges, so saving the profile page does not wipe fields kept elsewhere (the company holidays), and vice versa.
export async function saveProfile(id, data) {
  await setDoc(doc(db, "profiles", id), sanitize(data), { merge: true });
}

// Reminders: one document per reminder, addressed to a person's sign-in email (lowercase) in "to".
// A note to yourself has to == from; "Send reminder" writes one addressed to the stage owner.
export function watchReminders(email, callback, onError) {
  return onSnapshot(
    query(collection(db, "reminders"), where("to", "==", email)),
    (snap) => callback(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    onError
  );
}

export async function saveReminder(id, data) {
  await setDoc(doc(db, "reminders", id), sanitize(data), { merge: true });
}

export async function deleteReminder(id) {
  await deleteDoc(doc(db, "reminders", id));
}
