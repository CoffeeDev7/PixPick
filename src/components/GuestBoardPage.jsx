import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { doc, serverTimestamp, writeBatch } from "firebase/firestore";
import { db } from "../firebase";
import CreateBoardModal from "./modals/CreateBoardModal";
import PasteBox from "./PasteBox";
import { prepareImageForFirestore } from "../lib/prepareImageForFirestore";
import "./GuestBoardPage.css";

const MAX_FIRESTORE_BATCH_ESTIMATED_BYTES = 8 * 1024 * 1024;

const createLocalId = () =>
  globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function saveGuestBoard(user, draft) {
  if (!user || !draft) throw new Error("Sign in to save this board.");
  if (draft.picks.length > 498) {
    throw new Error("This board has too many picks to save at once. Remove some picks and try again.");
  }

  const boardRef = doc(db, "boards", draft.id);
  const batch = writeBatch(db);
  const boardTitle = draft.title.trim() || "Untitled Board";

  batch.set(boardRef, {
    title: boardTitle,
    ownerId: user.uid,
    picksCount: draft.picks.length,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, "boards", boardRef.id, "collaborators", user.uid), {
    id: user.uid,
    role: "owner",
    boardId: boardRef.id,
    boardTitle,
    ownerId: user.uid,
  });

  let estimatedPayloadBytes = 2048;
  const preparedImages = [];
  for (const [index, pick] of draft.picks.entries()) {
    const preparedImage = await prepareImageForFirestore(pick.file || pick.src);
    estimatedPayloadBytes += (preparedImage.imageBytes
      ? preparedImage.size
      : new TextEncoder().encode(preparedImage.src).byteLength) + 512;
    if (estimatedPayloadBytes > MAX_FIRESTORE_BATCH_ESTIMATED_BYTES) {
      throw new Error("This board is too large to save at once. Remove some picks or use smaller images.");
    }

    preparedImages.push({ index, pick, preparedImage });
  }

  for (const { index, pick, preparedImage } of preparedImages) {
    const imageRef = doc(db, "boards", boardRef.id, "images", pick.id);
    const imageData = {
      createdBy: user.uid,
      createdAt: serverTimestamp(),
      rating: null,
      size: preparedImage.size ?? null,
      order: index,
    };

    if (preparedImage.imageBytes) {
      imageData.imageBytes = preparedImage.imageBytes;
      imageData.contentType = preparedImage.contentType;
    } else {
      imageData.src = preparedImage.src;
    }

    batch.set(imageRef, imageData);
  }

  await batch.commit();
  return boardRef.id;
}

export function GuestHomePage({ login, onCreateBoard }) {
  const [loginError, setLoginError] = useState("");

  const handleSignIn = async () => {
    setLoginError("");
    try {
      await login();
    } catch (error) {
      console.error("Google sign-in failed:", error);
      setLoginError("Google sign-in was cancelled or failed. You can still create a temporary board.");
    }
  };

  return (
    <main className="guest-home">
      <header className="guest-home__header">
        <span className="guest-home__logo">PixPick</span>
        <button type="button" className="guest-home__sign-in" onClick={handleSignIn}>
          Sign in with Google
        </button>
      </header>
      <section className="guest-home__intro">
        {loginError && <p className="guest-board__error" role="alert">{loginError}</p>}
        <p className="guest-home__eyebrow">YOUR VISUAL PLAYGROUND</p>
        <h1>Collect what catches your eye.</h1>
        <p className="guest-home__description">
          Start a board and add picks right away. No account needed to try it.
        </p>
        <CreateBoardModal
          user={null}
          onCreateGuest={onCreateBoard}
          triggerLabel="Create a board"
        />
        <p className="guest-home__note">Sign in with Google only when you want to save or share.</p>
      </section>
    </main>
  );
}

export function GuestBoardClaim({ user, draft, onSaved }) {
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!user || !draft) return;
    let active = true;

    saveGuestBoard(user, draft)
      .then((boardId) => {
        if (active) {
          onSaved?.();
          navigate(`/board/${boardId}`, { replace: true });
        }
      })
      .catch((saveError) => {
        console.error("Could not save temporary board:", saveError);
        if (active) {
          const message = saveError.message === "GIF_TOO_LARGE"
            ? "One of your GIFs is too large to save. Remove it or use a smaller GIF."
            : saveError.message === "IMAGE_TOO_LARGE"
              ? "One of your images is too large to save. Remove it or use a smaller image."
              : saveError.message || "Could not save this board. Please try again.";
          setError(message);
        }
      });

    return () => {
      active = false;
    };
  }, [user, draft, retry, navigate, onSaved]);

  if (!draft) {
    return (
      <main className="guest-claim">
        <h1>This temporary board is no longer available.</h1>
        <p>Temporary boards only stay open for the current browser session.</p>
        <button type="button" onClick={() => navigate("/", { replace: true })}>Go to PixPick</button>
      </main>
    );
  }

  return (
    <main className="guest-claim" aria-live="polite">
      {error ? (
        <>
          <h1>Your board hasn’t been saved yet</h1>
          <p>{error}</p>
          <button type="button" onClick={() => { setError(""); setRetry((value) => value + 1); }}>
            Try again
          </button>
        </>
      ) : (
        <>
          <div className="guest-claim__spinner" aria-hidden="true" />
          <h1>Saving your board…</h1>
          <p>Your picks are being added to your account.</p>
        </>
      )}
    </main>
  );
}

export default function GuestBoardPage({ draft, setDraft, onSignIn }) {
  const navigate = useNavigate();
  const [selectedPick, setSelectedPick] = useState(null);
  const [signInError, setSignInError] = useState("");
  const picksRef = useRef(draft?.picks || []);
  picksRef.current = draft?.picks || [];

  useEffect(() => () => {
    picksRef.current.forEach((pick) => {
      if (pick.previewUrl) URL.revokeObjectURL(pick.previewUrl);
    });
  }, []);

  useEffect(() => {
    if (!selectedPick) return;
    const onKeyDown = (event) => {
      if (event.key === "Escape") setSelectedPick(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedPick]);

  const addGuestPick = async (source) => {
    const isFile = source instanceof Blob;
    const pick = {
      id: createLocalId(),
      ...(isFile ? { file: source, previewUrl: URL.createObjectURL(source) } : { src: source }),
      name: isFile ? source.name || "Image" : "Image link",
    };
    setDraft((current) => current ? { ...current, picks: [...current.picks, pick] } : current);
  };

  const removePick = (pick) => {
    if (pick.previewUrl) URL.revokeObjectURL(pick.previewUrl);
    setDraft((current) => current
      ? { ...current, picks: current.picks.filter((item) => item.id !== pick.id) }
      : current);
  };

  if (!draft) {
    return (
      <main className="guest-claim">
        <h1>This temporary board is no longer available.</h1>
        <p>Temporary boards only stay open for the current browser session.</p>
        <button type="button" onClick={() => navigate("/", { replace: true })}>Create a new board</button>
      </main>
    );
  }

  return (
    <main className="guest-board">
      <header className="guest-board__header">
        <button type="button" className="guest-board__back" onClick={() => navigate("/")}>
          PixPick
        </button>
        <button
          type="button"
          className="guest-board__save"
          onClick={async () => {
            setSignInError("");
            try {
              await onSignIn();
            } catch (error) {
              console.error("Google sign-in failed:", error);
              setSignInError("Sign-in was cancelled or failed. Your temporary board is still here.");
            }
          }}
        >
          Sign in to save & share
        </button>
      </header>

      <section className="guest-board__content">
        <div className="guest-board__title-row">
          <div>
            <h1>{draft.title}</h1>
            <p>{draft.picks.length} {draft.picks.length === 1 ? "pick" : "picks"} <span>·</span> Temporary board</p>
          </div>
          <span className="guest-board__draft-badge">Not saved</span>
        </div>

        <div className="guest-board__notice">
          This board is temporary and will clear when you refresh or leave. Sign in with Google to save it to your account and share it.
        </div>
        {signInError && <p className="guest-board__error" role="alert">{signInError}</p>}

        <PasteBox
          modalIndex={null}
          boardTitle={draft.title}
          user={null}
          setLastOpenedShort={() => {}}
          onGuestAdd={addGuestPick}
        />

        {draft.picks.length > 0 ? (
          <div className="guest-board__grid">
            {draft.picks.map((pick) => (
              <article className="guest-board__pick" key={pick.id}>
                <button
                  type="button"
                  className="guest-board__preview"
                  onClick={() => setSelectedPick(pick)}
                  aria-label={`Preview ${pick.name}`}
                >
                  <img src={pick.previewUrl || pick.src} alt={pick.name} />
                </button>
                <button
                  type="button"
                  className="guest-board__remove"
                  onClick={() => removePick(pick)}
                  aria-label={`Remove ${pick.name}`}
                  title="Remove pick"
                >
                  ×
                </button>
              </article>
            ))}
          </div>
        ) : (
          <section className="guest-board__empty">
            <h2>Your board is ready</h2>
            <p>Use the + button to paste, choose, or drop your first image.</p>
          </section>
        )}
      </section>

      {selectedPick && (
        <div className="guest-board__lightbox" onClick={() => setSelectedPick(null)}>
          <button
            type="button"
            className="guest-board__lightbox-close"
            onClick={() => setSelectedPick(null)}
            aria-label="Close preview"
          >
            ×
          </button>
          <img
            src={selectedPick.previewUrl || selectedPick.src}
            alt={selectedPick.name}
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      )}
    </main>
  );
}
