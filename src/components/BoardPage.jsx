// BoardPage.jsx 
import PresenceBeacon from './PresenceBeacon';
import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { db } from '../firebase';
import {
  doc, documentId, getDoc, getDocs, collection, addDoc, onSnapshot, query, orderBy, serverTimestamp, updateDoc, deleteDoc,
  limit, setDoc, where, increment
} from 'firebase/firestore';
import './BoardPage.css'; 
import ImageGrid from './ImageGrid'; 
import Modal from './modals/Modal'; 
import CommentsModal from './modals/CommentsModal'; 
import BoardCommentsModal from './modals/BoardCommentsModal'; 
import Toast from './Toast';
import CollaboratorsModal from './modals/CollaboratorsModal';
import { supabase } from "../lib/supabase";
import PasteBox from './PasteBox';
import {
  useBoardAndCollaborators, useCollaboratorProfiles,  useImagesSubscription,  useCommentCounts,
  useBoardCommentsCount,  useDeepLinkImageOpen,  useModalKeyboardNavigation,  useEscapeToExit,
  useMountLogger,  useOutsideClick,  useFetchBoardTitle,
} from '../hooks/BoardPage.hooks';
import Loader from './Loader';
import { SettingsModal } from './modals/SettingsModal';

import BoardCommentsDrawer from './modals/BoardCommentsDrawer';
import { PLACEHOLDERS, setImgFallback } from '../lib/images';

// Default settings
const defaultSettings = {
  animateEnabled: true,
  showCaptions: true,
  darkMode: false,
  // add more variables here as needed
};

export default function BoardPage({ user }) {
  const { id: boardId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const menuRef = useRef(null);
  
  // Load settings from localStorage, fallback to defaultSettings
  const [settings, setSettings] = useState(() => {
    const saved = localStorage.getItem("boardSettings");
    return saved ? JSON.parse(saved) : defaultSettings;
  });

  // multi-select state
const [multiSelectMode, setMultiSelectMode] = useState(false);
const [selectedImages, setSelectedImages] = useState(new Set()); // Set of image ids
const [bulkDeleting, setBulkDeleting] = useState(false);


  // Reorder state (jiggle + drag)
const [reorderMode, setReorderMode] = useState(false); // toggles jiggle & drag;

  //const [images, setImages] = useState([]);
  // const [boardTitle, setBoardTitle] = useState('');
  const [toast, setToast] = useState(null); // { msg, type, duration }
  const [modalIndex, setModalIndex] = useState(null);
  // Board menu (3-dots)
  const [showBoardMenu, setShowBoardMenu] = useState(false);

  // put once in the component body (used by other effects sometimes)
  const imagesUnsubRef = useRef(null);

  // Comments modal state (image-level)
  const [commentModalOpen, setCommentModalOpen] = useState(false);
  const [commentList, setCommentList] = useState([]);
  const [commentText, setCommentText] = useState('');
  const commentsUnsubRef = useRef(null);

  const [open, setOpen] = useState(false);

  // board-level comments (small button beside 3-dots)
  const [boardCommentModalOpen, setBoardCommentModalOpen] = useState(false);
  const [boardCommentList, setBoardCommentList] = useState([]);
  const [boardCommentText, setBoardCommentText] = useState('');
  const boardCommentsUnsubRef = useRef(null);
  //const [boardCommentsCount, setBoardCommentsCount] = useState(0);

  // Collaborators modal
  const [isCollaboratorsModalOpen, setIsCollaboratorsModalOpen] = useState(false);

  const openCollaboratorsModal = () => setIsCollaboratorsModalOpen(true);
  const closeCollaboratorsModal = () => setIsCollaboratorsModalOpen(false);

  // per-image comment counts map { imageId: number }
  //const [commentCounts, setCommentCounts] = useState({});
  const commentCountsUnsubsRef = useRef(new Map());

  // whether to notify collaborators when posting an image comment
  const [notifyFriends, setNotifyFriends] = useState(false);

  // separate flag for board-level comments
  const [boardNotifyFriends, setBoardNotifyFriends] = useState(false);


  // -------------------- useEffects --------------------
  // Complex useeffects  into HOOOKS --------------------
  const { images, imagesLoading } = useImagesSubscription(boardId);
  const commentCounts = useCommentCounts(boardId, images);
  const boardCommentsCount = useBoardCommentsCount(boardId);
  useDeepLinkImageOpen(location.search, images, setModalIndex);
  useModalKeyboardNavigation(modalIndex, images.length, setModalIndex);
  useEscapeToExit(reorderMode, () => { setReorderMode(false); showToast('Reorder mode exited','info',1200); });
  useMountLogger('BoardPage');
  useOutsideClick(menuRef, () => setShowBoardMenu(false), showBoardMenu);
  const { boardTitle, lastOpenedShort, setLastOpenedShort } = useFetchBoardTitle(boardId);
  const { setBoardTitle, collaborators, timeAgoShort, getProfileCached,  collaboratorUIDs} = useBoardAndCollaborators(boardId)
  const collaboratorProfiles = useCollaboratorProfiles(collaboratorUIDs);

    // Persist settings in localStorage whenever they change
  useEffect(() => {
    localStorage.setItem("boardSettings", JSON.stringify(settings));
  }, [settings]);

  // -------------------- Toast helper --------------------
  const showToast = (msg, type = 'info', duration = 5000) => {
    setToast({ msg, type, duration });
    setTimeout(() => setToast(null), duration);
  };


  // -------------------- Reorder helpers --------------------
const toggleReorder = () => {
  setReorderMode((s) => {
    // if turning off, clear drag state
    if (s) {
      // do nothing for now
    }
    return !s;
  });
};

const toggleSelectImage = (imageId) => {
  setSelectedImages((prev) => {
    const next = new Set(prev);
    if (next.has(imageId)) next.delete(imageId);
    else next.add(imageId);
    return next;
  });
};

// select all images currently loaded
const selectAllImages = () => {
  setSelectedImages(new Set(images.map(i => i.id)));
};
const clearSelection = () => setSelectedImages(new Set());

// keyboard delete key handling for multi-select
useEffect(() => {
  const onKey = (e) => {
    if (!multiSelectMode) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedImages.size > 0) {
      e.preventDefault();
      handleDeleteSelected();
    }
    if (e.key === 'Escape' && multiSelectMode) {
      setMultiSelectMode(false);
      clearSelection();
    }
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}, [multiSelectMode, selectedImages]);

// -------------------- comments handling --------------------
  // open comments modal for a specific image (by index)
  const openCommentsForIndex = (index) => {
    const image = images[index];
    if (!image) return;
    setCommentModalOpen(true);

    const commentsRef = collection(db, 'boards', boardId, 'images', image.id, 'comments');
    const q = query(commentsRef, orderBy('createdAt', 'desc'), limit(200));
    if (commentsUnsubRef.current) commentsUnsubRef.current();
    commentsUnsubRef.current = onSnapshot(q, async (snap) => {
      const raw = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      // enrich with creator profile (displayName + photoURL)
      const enriched = await Promise.all(raw.map(async (c) => {
        const prof = await getProfileCached(c.createdBy);
        return { ...c, creatorName: prof.displayName, creatorPhoto: prof.photoURL };
      }));
      setCommentList(enriched);
    });
  };
  // -------------------- board-level comments modal --------------------
    const openBoardComments = () => {
      setBoardCommentModalOpen(true);
      const ref = collection(db, 'boards', boardId, 'comments');
      const q = query(ref, orderBy('createdAt', 'desc'), limit(200));
      if (boardCommentsUnsubRef.current) boardCommentsUnsubRef.current();
      boardCommentsUnsubRef.current = onSnapshot(q, async (snap) => {
        const raw = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        const enriched = await Promise.all(raw.map(async (c) => {
          const prof = await getProfileCached(c.createdBy);
          return { ...c, creatorName: prof.displayName, creatorPhoto: prof.photoURL };
        }));
        setBoardCommentList(enriched);
      });
    };


  // delete single image (from Firestore + Supabase if applicable)
  const handleDeleteImage = async (imageId, index) => {
    const confirmDelete = window.confirm("Delete this pick?");
    if (!confirmDelete) {
      return;
    }

    setModalIndex(null); // close modal if open

    try {
      // 1. Get Firestore doc
      const imageDocRef = doc(db, "boards", boardId, "images", imageId);
      //console.log("[Delete] Fetching Firestore doc:", imageDocRef.path);

      const imageDocSnap = await getDoc(imageDocRef);
      if (!imageDocSnap.exists()) {
        console.warn("[Delete] Firestore doc does not exist for:", imageId);
      } else {
        console.log("[Delete] Firestore doc data:", imageDocSnap.data());
      }

      if (imageDocSnap.exists()) {
        const { src, storage } = imageDocSnap.data();
        //console.log("[Delete] Image src from Firestore:", src);
        //console.log("[Delete] Storage object from Firestore:", storage);

        if (storage?.path) {
          // 2. Derive Supabase storage path
          const storagePath = storage.path;
          //console.log("[Delete] Derived storage path:", storagePath);

          // 3. Try Supabase delete
          const { data, error: supabaseError } = await supabase.storage
            .from("pixpick-images")
            .remove([storagePath]);

          //console.log("[Delete] Supabase response:", { data, supabaseError });

          if (supabaseError) {
            console.error("[Delete] Supabase deletion error:", supabaseError);
            showToast("Could not delete from storage", "error", 3000);
            return; // bail out before Firestore delete
          }
        } else {
          console.warn("[Delete] No src field found in Firestore doc");
        }
      }

      // 4. Delete Firestore doc
      //console.log("[Delete] Deleting Firestore doc:", imageDocRef.path);
      await deleteDoc(imageDocRef);

      // 5. Success cleanup -> decrease board's picksCount
      const boardRef = doc(db, "boards", boardId);
      await updateDoc(boardRef, { picksCount: increment(-1) });

      console.log("[Delete] Successfully deleted Firestore doc:", imageId);
      showToast("Pick deleted", "success", 2500);
    } catch (err) {
      console.error("[Delete] Unexpected error:", err);
      showToast("Could not delete pick", "error", 3000);
    }
  };

  // delete multiple selected images (from Firestore + Supabase if applicable)
  const handleDeleteSelected = async () => {
  if (selectedImages.size === 0) return;
  const confirmDelete = window.confirm(`Delete ${selectedImages.size} selected picks? This cannot be undone.`);
  if (!confirmDelete) return;

  setBulkDeleting(true);
  showToast(`Deleting ${selectedImages.size} picks...`, 'info', 20000);

  try {
    // gather docs for selected images
    const selectedIds = Array.from(selectedImages);
    // fetch metadata for each (to read storage.path if present)
    const docRefs = selectedIds.map(id => doc(db, 'boards', boardId, 'images', id));
    // read docs in parallel
    const docSnaps = await Promise.all(docRefs.map(r => getDoc(r)));

    // collect supabase storage paths to remove
    const urlPrefix = import.meta.env.VITE_SUPABASE_URLPREFIX || '';
    const storagePaths = [];

    // docs to delete (where doc exists)
    const docsToDelete = [];

    docSnaps.forEach((snap, idx) => {
      if (!snap.exists()) return;
      const d = snap.data() || {};
      docsToDelete.push({ id: snap.id, data: d });
      if (d.storage?.path) {
        storagePaths.push(d.storage.path);
      } else if (d.src && urlPrefix && d.src.startsWith(urlPrefix)) {
        // derive path from signed url prefix -> remove prefix
        storagePaths.push(d.src.replace(urlPrefix, ''));
      }
    });

    // 1) remove files from Supabase (if any)
    if (storagePaths.length > 0) {
      try {
        const { error: supabaseError } = await supabase.storage
          .from('pixpick-images')
          .remove(storagePaths);
        if (supabaseError) {
          console.warn('Supabase bulk delete error:', supabaseError);
          // don't fully abort: still attempt to delete Firestore docs, but notify user
          showToast('Some storage deletions failed — check console', 'error', 5000);
        }
      } catch (err) {
        console.error('Supabase bulk delete exception:', err);
        showToast('Storage deletion failed — check console', 'error', 5000);
      }
    }

    // 2) delete Firestore docs
    await Promise.all(docsToDelete.map(d => deleteDoc(doc(db, 'boards', boardId, 'images', d.id))));

    // 3) success cleanup
    setSelectedImages(new Set());
    setMultiSelectMode(false);
    showToast(`Deleted ${docsToDelete.length} picks`, 'success', 3500);

    // decrement picksCount by that amount
    if (docsToDelete.length > 0) {
      const boardRef = doc(db, 'boards', boardId);
      await updateDoc(boardRef, { picksCount: increment(-docsToDelete.length) });
    }

    // If modal is open on a deleted image, close it
    if (modalIndex != null) {
      const modalImage = images[modalIndex];
      if (modalImage && selectedIds.includes(modalImage.id)) {
        setModalIndex(null);
      }
    }
  } catch (err) {
    console.error('Bulk delete failed:', err);
    showToast('Could not delete selected picks', 'error', 5000);
  } finally {
    setBulkDeleting(false);
  }
};

  // -------------------- Share board logic --------------------
const handleShareBoard = () => {
  // make a quick overlay with an input + your card
  const overlay = document.createElement("div");
  overlay.style = `
    position: fixed; top: 20px; left: 50%; transform: translateX(-50%);
    background: #fff; padding: 16px; border-radius: 8px;
    box-shadow: 0 2px 12px rgba(0,0,0,0.25);
    display: flex; flex-direction: column; gap: 12px; z-index: 9999;
    width: 300px;
  `;
  overlay.innerHTML = `
    <label style="font-weight: bold;">Enter email to share:</label>
    <input type="text" id="shareEmailInput" placeholder="Enter email"
      style="padding: 8px; border: 1px solid #ccc; border-radius: 6px; width: 100%;" />
    <div id="quickCard" style="
      display: flex; align-items: center; gap: 10px; cursor: pointer;
      padding: 8px; border: 1px solid #eee; border-radius: 6px;
      background: #f9f9f9;
    ">
      <img src="https://lh3.googleusercontent.com/a/ACg8ocIeDVvBYzPUvLuvJvrLEZ_m32K__iYmw1dKDc-WQnQXWlhRASdC=s96-c"
        style="width:36px; height:36px; border-radius:50%;" />
      <div style="display:flex; flex-direction:column;">
        <strong>Karthik</strong>
      </div>
    </div>
    <div style="display:flex; justify-content:flex-end; gap: 8px;">
      <button id="cancelShareBtn" style="padding:6px 12px;">Cancel</button>
      <button id="confirmShareBtn" style="padding:6px 12px; background:#4caf50; color:#fff; border:none; border-radius:4px;">Share</button>
    </div>
  `;
  document.body.appendChild(overlay);

  const input = overlay.querySelector("#shareEmailInput");
  const quickCard = overlay.querySelector("#quickCard");
  const cancelBtn = overlay.querySelector("#cancelShareBtn");
  const confirmBtn = overlay.querySelector("#confirmShareBtn");

  quickCard.onclick = () => {
    input.value = "satyakarthik2020@gmail.com"; // autofill
  };

  cancelBtn.onclick = () => {
    document.body.removeChild(overlay);
  };

  confirmBtn.onclick = async () => {
    const email = input.value.trim();
    if (!email) return;
    await shareWithEmail(email);
    document.body.removeChild(overlay);
  };
};

const shareWithEmail = async (email) => {
  try {
    const q = query(collection(db, "users"), where("email", "==", email));
    const snap = await getDocs(q);
    if (snap.empty) {
      showToast("User not found", "error", 3000);
      return;
    }
    const userDoc = snap.docs[0];
    const uid = userDoc.id;

    await setDoc(doc(db, "boards", boardId, "collaborators", uid), {
      role: "collaborator",
      addedAt: serverTimestamp(),
    });

    try {
      const payload = {
        type: "shared_board",
        text: `${user.displayName || "Someone"} shared a board with you: ${boardTitle || ""}`,
        createdAt: serverTimestamp(),
        read: false,
        boardId,
        actor: user.uid,
        url: `/board/${boardId}`,
      };
      await addDoc(collection(db, "users", uid, "notifications"), payload);
    } catch (err) {
      console.warn("Could not create share notification", err);
    }

    showToast("Board shared", "success", 2500);
  } catch (err) {
    console.error("share board error", err);
    showToast("Could not share board", "error", 3000);
  }
};



  // -------------------- board rename / delete (3-dot menu) --------------------
  const handleRename = async (boardIdParam, currentTitle) => {
    const newTitle = prompt('Enter new title', currentTitle);
    if (newTitle && newTitle.trim() !== '') {
      const boardRef = doc(db, 'boards', boardIdParam);
      const capitalizedTitle = newTitle.trim().charAt(0).toUpperCase() + newTitle.trim().slice(1);
      try {
        await updateDoc(boardRef, { title: capitalizedTitle });
        showToast('Board renamed', 'success', 2000);
        setShowBoardMenu(false);
      } catch (err) {
        console.error('rename error', err);
        showToast('Could not rename board', 'error', 3000);
      }
    }
  };

const handleDeleteBoard = async (boardIdParam) => {
  const confirmDelete = window.confirm("Are you sure you want to delete this board?");
  if (!confirmDelete) return;

  try {
    // 1. Get all images under this board
    const imagesSnap = await getDocs(collection(db, "boards", boardIdParam, "images"));

    const urlPrefix = import.meta.env.VITE_SUPABASE_URLPREFIX;
    const storagePaths = [];

    imagesSnap.forEach((docSnap) => {
      const { src } = docSnap.data();
      if (src?.startsWith(urlPrefix)) {
        const storagePath = src.replace(urlPrefix, ""); // e.g. boards/boardId/file.png
        storagePaths.push(storagePath);
      }
    });

    // 2. Delete from Supabase in one go
    if (storagePaths.length > 0) {
      const { error: supabaseError } = await supabase.storage
        .from("pixpick-images")
        .remove(storagePaths);

      if (supabaseError) {
        console.error("Supabase deletion error:", supabaseError);
        showToast("Could not delete images from storage", "error", 3000);
        return; // don’t delete Firestore board if Supabase cleanup fails
      }
    }

    // 3. Delete Firestore images
    await Promise.all(
      imagesSnap.docs.map((d) =>
        deleteDoc(doc(db, "boards", boardIdParam, "images", d.id))
      )
    );

    // 4. Delete collaborators
    const collabSnap = await getDocs(collection(db, "boards", boardIdParam, "collaborators"));
    await Promise.all(
      collabSnap.docs.map((d) =>
        deleteDoc(doc(db, "boards", boardIdParam, "collaborators", d.id))
      )
    );

    // 5. Delete the board itself
    await deleteDoc(doc(db, "boards", boardIdParam));

    showToast("Board and all its picks deleted 🎯", "success", 2500);
    navigate("/");
  } catch (err) {
    console.error("delete board error", err);
    showToast("Could not delete board", "error", 3000);
  }
};

  const isMobile = window.innerWidth < 768;
  const allImagesSelected = images.length > 0 && selectedImages.size === images.length;

  return (
    <div style={{ marginTop: '0px' }} className='boardpage'>
      { /* show loader while images are loading */ }
      <Loader visible={imagesLoading} text={`Loading ${boardTitle ? boardTitle : 'board'}…`} />
      <SettingsModal open={open} setOpen={setOpen} settings={settings} setSettings={setSettings} />


        {/* back button  */}
        <button className="fixed-back-btn" onClick={() => navigate(-1)} aria-label="Go back" title="Back">
        {/* simple left chevron SVG */}
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden>
          <path d="M15 6 L9 12 L15 18" />
        </svg>
        </button>

      {/* Board title and actions */}
      <div className={`board-header${multiSelectMode ? ' board-header--selecting' : ''}`}>
        <div className="board-header-copy">
          <h2 className="board-header-title">{boardTitle}</h2>
          <div className="board-header-meta">
            <span>{images.length} {images.length === 1 ? 'pick' : 'picks'}</span>
            {lastOpenedShort && (
              <>
                <span className="board-header-meta__separator" aria-hidden="true">·</span>
                <span>Updated {lastOpenedShort}</span>
              </>
            )}
          </div>
        </div>
        <div className={`board-actions${multiSelectMode ? ' board-actions--selecting' : ''}`} role="group" aria-label="Board actions">

          {!multiSelectMode && (
            <>
          {/* share board button */}
          <button type="button" onClick={handleShareBoard} title="Share board" aria-label="Share board" className="board-action-icon board-action-icon--mobile-overflow">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
          </button>

          {/* board comments button */}
          <button
            type="button"
            aria-label={`Board comments${boardCommentsCount ? `, ${boardCommentsCount}` : ''}`}
            title="Board comments"
            onClick={openBoardComments}
            className="board-action-icon board-action-icon--mobile-overflow"
          >
            {/* chat bubble svg */}
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            {boardCommentsCount > 0 && (
              <span className="board-action-badge">{boardCommentsCount}</span>
            )}
          </button>
            </>
          )}

        {/* Multi-select toggle */}
        <button
          onClick={() => {
            const turningOn = !multiSelectMode;
            setMultiSelectMode(turningOn);
            if (!turningOn) clearSelection();
          }}
          type="button"
          aria-pressed={multiSelectMode}
          className={`board-action-select${multiSelectMode ? ' board-action-select--done' : ''}`}
          disabled={!multiSelectMode && (images.length === 0 || reorderMode)}
          title={multiSelectMode ? "Finish selecting" : reorderMode ? "Finish reordering first" : "Select picks"}
        >
          {!multiSelectMode && (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="4" y="4" width="16" height="16" rx="3" />
            </svg>
          )}
          {multiSelectMode ? 'Done' : 'Select'}
        </button>

        {multiSelectMode && (
          <>
            <span className="board-selection-count" aria-live="polite">
              {selectedImages.size} selected
            </span>
            <button
              type="button"
              className="board-selection-button"
              onClick={() => allImagesSelected ? clearSelection() : selectAllImages()}
            >
              {allImagesSelected ? 'Clear all' : 'Select all'}
            </button>

            <button
              type="button"
              className="board-selection-button board-selection-button--delete"
              onClick={handleDeleteSelected}
              disabled={selectedImages.size === 0 || bulkDeleting}
              title="Delete selected picks"
            >
              {bulkDeleting ? 'Deleting…' : `Delete${selectedImages.size > 0 ? ` (${selectedImages.size})` : ''}`}
            </button>
          </>
        )}

        {!multiSelectMode && (
          <>
          <div className="board-menu-anchor" ref={menuRef}>
            <button type="button" aria-label="More board options" title="More board options" aria-haspopup="menu" aria-expanded={showBoardMenu} onClick={() => setShowBoardMenu((s) => !s)} className="board-action-icon">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
            </button>

          {/* 3-dots menu */}
          {showBoardMenu && (
            <div className="board-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className="board-menu-item board-menu-item--mobile-only"
                onClick={() => {
                  setShowBoardMenu(false);
                  handleShareBoard();
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="18" cy="5" r="3" />
                  <circle cx="6" cy="12" r="3" />
                  <circle cx="18" cy="19" r="3" />
                  <path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" />
                </svg>
                Share board
              </button>
              <button
                type="button"
                role="menuitem"
                className="board-menu-item board-menu-item--mobile-only"
                onClick={() => {
                  setShowBoardMenu(false);
                  openBoardComments();
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                Board comments{boardCommentsCount > 0 ? ` (${boardCommentsCount})` : ''}
              </button>
              <div className="board-menu-divider board-menu-divider--mobile-only" />
              <button
                type="button"
                role="menuitem"
                className="board-menu-item"
                onClick={() => {
                  setShowBoardMenu(false);
                  setOpen(true);
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 0 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5v.1a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 0 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1h-.1a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 0 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3 1.7 1.7 0 0 0 1-1.5v-.1a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 0 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8 1.7 1.7 0 0 0 1.5 1h.1a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
                </svg>
                Display settings
              </button>
              <div className="board-menu-divider" />

              <button
                type="button"
                role="menuitem"
                className="board-menu-item"
                onClick={() => {
                  setShowBoardMenu(false);
                  handleRename(boardId, boardTitle);
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>
                Rename
              </button>

              <button
                type="button"
                role="menuitem"
                aria-pressed={reorderMode}
                onClick={() => {
                  setShowBoardMenu(false);
                  toggleReorder();
                }}
                title={reorderMode ? "Finish reordering" : "Reorder images"}
                className={`board-menu-item${reorderMode ? ' board-menu-item--active' : ''}`}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M8 5h12M8 12h12M8 19h12M4 5h.01M4 12h.01M4 19h.01" />
                </svg>
                {reorderMode ? 'Finish reordering' : 'Reorder picks'}
              </button>

              <div className="board-menu-divider" />
              <button
                type="button"
                role="menuitem"
                className="board-menu-item board-menu-item--danger"
                onClick={() => {
                  setShowBoardMenu(false);
                  handleDeleteBoard(boardId);
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m4 4v7m6-7v7"/></svg>
                Delete board
              </button>

            </div>
          )}
          </div>
          </>
        )}
        </div>

        <div className="board-community-row">
          <button
            type="button"
            className="board-collaborator-avatars"
            onClick={openCollaboratorsModal}
            aria-label="Open collaborators"
            title={collaboratorProfiles.length > 0 ? collaboratorProfiles.map(p => p.displayName || 'Unknown User').join(', ') : 'No collaborators'}
          >
            {collaboratorProfiles.map((profile, i) => {
              const photo = profile.photoURL && profile.photoURL !== 'null' ? profile.photoURL : PLACEHOLDERS.profile;
              const name = profile.displayName || "Unknown User";
              return (
                <img
                  key={profile.uid}
                  src={photo}
                  alt=""
                  title={name}
                  onError={(e) => setImgFallback(e.currentTarget, PLACEHOLDERS.profile)}
                  style={{
                    width: 32,
                    height: 32,
                    marginLeft: i === 0 ? 0 : -10,
                    borderRadius: '50%',
                    objectFit: 'cover',
                    zIndex: collaboratorProfiles.length - i,
                    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.5)',
                  }}
                />
              );
            })}
          </button>
          <CollaboratorsModal
            isOpen={isCollaboratorsModalOpen}
            onClose={closeCollaboratorsModal}
            collaboratorProfiles={collaboratorProfiles}
          />
          <PresenceBeacon name="Subash" />
        </div>
      </div>

      {/* Paste box */}
      <style>{`
          @keyframes pulseBorder {
            0% { box-shadow: 0 0 0 0 rgba(33, 150, 243, 0.6); }
            50% { box-shadow: 0 0 10px 4px rgba(33, 150, 243, 0.9); }
            100% { box-shadow: 0 0 0 0 rgba(33, 150, 243, 0.3); }
          }
      `}</style>

      {/* Text area for paste / drag-and-drop */}
      <PasteBox modalIndex={modalIndex} boardId={boardId} boardTitle={boardTitle} user={user} setLastOpenedShort={setLastOpenedShort}/>


      {/* Images grid */}
      {images.length !== 0 && !imagesLoading && (
      <ImageGrid
        images={images}
        reorderMode={reorderMode}
        setReorderMode={setReorderMode}
        setModalIndex={setModalIndex}
        multiSelectMode={multiSelectMode}
        selectedImages={selectedImages}
        toggleSelectImage={toggleSelectImage}
      />
      )}
      
      {/* show when no images in board */}
      {/* Empty board state */}
      {images.length === 0 && !imagesLoading && (
        <section className="empty-board" aria-labelledby="empty-board-title">
          <div className="empty-board__icon" aria-hidden="true">
            <svg viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
              <rect x="7" y="8" width="34" height="31" rx="4" />
              <circle cx="17" cy="18" r="3" />
              <path d="m10 34 9-9 7 6 5-6 7 9" />
              <circle cx="37" cy="36" r="8" className="empty-board__plus-circle" />
              <path d="M37 32v8M33 36h8" className="empty-board__plus" />
            </svg>
          </div>
          <h3 id="empty-board-title" className="empty-board__title">No picks yet</h3>
          <p className="empty-board__description">Add your first pick to get started.</p>
        </section>
      )}


      {/* Modal */}
      <Modal
        images={images}
        modalIndex={modalIndex}
        setModalIndex={setModalIndex}
        commentCounts={commentCounts}
        openCommentsForIndex={openCommentsForIndex}
        handleDeleteImage={handleDeleteImage}
        isMobile={isMobile}
        settings={settings}
      />
    
      {/* Comments modal (polished, glassy, teal gradient) */}
      <CommentsModal
        commentsUnsubRef={commentsUnsubRef} openCommentsForIndex={openCommentsForIndex} commentModalOpen={commentModalOpen} setCommentModalOpen={setCommentModalOpen}
        commentList={commentList} setCommentList={setCommentList} user={user} images={images} modalIndex={modalIndex} commentText={commentText}
        setCommentText={setCommentText} collaborators={collaborators} notifyFriends={notifyFriends} setNotifyFriends={setNotifyFriends} showToast={showToast}
        boardId={boardId} boardTitle={boardTitle}
      />

      {/* Board comments modal — polished glassy teal style */}
      <BoardCommentsDrawer open={boardCommentModalOpen} onClose={() => setBoardCommentModalOpen(false)} width={300}>
        <BoardCommentsModal
          boardCommentsUnsubRef={boardCommentsUnsubRef} openBoardComments={openBoardComments} boardCommentModalOpen={boardCommentModalOpen}
          setBoardCommentModalOpen={setBoardCommentModalOpen} boardCommentList={boardCommentList} setBoardCommentList={setBoardCommentList}
          user={user} collaboratorProfiles={collaboratorProfiles} boardCommentText={boardCommentText}  setBoardCommentText={setBoardCommentText}
          boardNotifyFriends={boardNotifyFriends} setBoardNotifyFriends={setBoardNotifyFriends} timeAgoShort={timeAgoShort}  showToast={showToast} boardId={boardId} boardTitle={boardTitle} collaborators={collaborators}
        />
      </BoardCommentsDrawer>

      {/* Toast */}
      <Toast toast={toast} setToast={setToast} />
    </div>
  );
}
