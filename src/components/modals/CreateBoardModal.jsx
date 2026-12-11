import { useState } from "react";
import { addDoc, collection, serverTimestamp, doc, setDoc } from "firebase/firestore";
import { db } from "../../firebase"; // adjust path if needed
import "./CreateBoardModal.css"; // optional: for custom styles
import confetti from "canvas-confetti";
import { FiPlus} from 'react-icons/fi';

const BOARD_NAME_EXAMPLES = [
  "TWICE memories",
  "Mina moments",
  "Favorite TWICE performances",
  "Mina moodboard",
  "Sana's favorite looks",
  "TWICE photo diary",
  "Nayeon inspiration",
  "TWICE era collection",
  "Weekend inspiration",
  "Places to visit someday",
  "Cozy home ideas",
  "Recipes to try",
  "Spring photo diary",
  "Books for rainy days",
  "Outfits I love",
  "Little moments with friends",
  "Ideas for my next adventure",
  "My favorite cafes",
  "Colors to keep around",
  "Memories from summer",
  "Pride and Prejudice",
];

export default function CreateBoardModal({ user, onCreate, onCreateGuest, triggerLabel }) {
  const [title, setTitle] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [exampleIndex, setExampleIndex] = useState(-1);
  const [creationError, setCreationError] = useState("");
  const closeModal = () => {
    setIsOpen(false);
    setCreationError("");
  };
  const openModal = () => {
    setCreationError("");
    setExampleIndex((currentIndex) => {
      const nextIndex = Math.floor(Math.random() * BOARD_NAME_EXAMPLES.length);
      return nextIndex === currentIndex
        ? (nextIndex + 1) % BOARD_NAME_EXAMPLES.length
        : nextIndex;
    });
    setIsOpen(true);
  };

  const createBoard = async () => {
    const boardTitle = title.trim();
    if (!boardTitle) return;

    try {
      if (!user) {
        if (!onCreateGuest) {
          throw new Error("Temporary boards are unavailable right now.");
        }
        onCreateGuest(boardTitle);
        setTitle("");
        setIsOpen(false);
        return;
      }

       // Create the board and set both createdAt and updatedAt (so it sorts correctly)
      const boardRef = await addDoc(collection(db, "boards"), {
        title: boardTitle,
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),   // ← important for immediate sort
                        // initialize count
      });

      // Add creator as collaborator (owner)
      const collabRef = doc(db, "boards", boardRef.id, "collaborators", user.uid);
      await setDoc(collabRef, {
        id: user.uid,
        role: "owner",
        boardId: boardRef.id,
        boardTitle,
        ownerId: user.uid,
      });


      setTitle("");
      setIsOpen(false);
      onCreate();

      //give confetti
      confetti({
        particleCount: 120,
        spread: 80,
        origin: { y: 0.6 },
      });
    } catch (error) {
      console.error("Error creating board:", error);
      setCreationError(error.message || "Could not create the board. Please try again.");
    }
  };

  return (
    <>
      
      {triggerLabel ? (
        <button type="button" className="create-board-modal__trigger" onClick={openModal}>
          {triggerLabel}
        </button>
      ) : (
      <div style={{
                  position: 'fixed',
                  bottom: '24px',
                  right: '24px',
                  zIndex: 1000, // stays above other content
                  transition: 'opacity 0.4s ease',
                  //opacity: modalIndex!=null ? 0 : (showFab ? 1 : 0), // hide when modal open
                  //pointerEvents: modalIndex != null || !showFab ? 'none' : 'auto', // avoid blocking clicks when hidden
                }}
                onMouseEnter={(e) => (e.currentTarget.style.opacity = 1)}
                onMouseLeave={(e) => (e.currentTarget.style.opacity = 1)}>
              <button
                onClick={openModal}
                aria-label="Add Pick"
                style={{
                  background: 'rgba(0,0,0,0.35)',
                  color: '#fff',
                  border: 'none',
                  width: '60px', // Set a fixed width
                  height: '60px', // Set a fixed height
                  borderRadius: '50%', // Make it circular
                  cursor: 'pointer',
                  boxShadow: '0 6px 15px rgba(0,0,0,0.42)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center', // Center the icon
                  backgroundColor: '#2e494a',
                  border: '1px solid #4a6f70',
                  outline: 'none',
                  transition: 'transform 0.2s ease, box-shadow 0.2s ease', // Add transition for smooth hover effects
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.transform = 'translateY(-2px)';
                  e.currentTarget.style.boxShadow = '0 4px 12px rgba(0,0,0,0.6)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.transform = 'translateY(0)';
                  e.currentTarget.style.boxShadow = '0 6px 15px rgba(0,0,0,0.42)';
                }}
              >
                <FiPlus size={32} />
                
              </button>
      
              
            </div>
      )}

      {/* Modal */}
      {isOpen && (
        <div
          className="create-board-modal-backdrop"
          onClick={closeModal}
        >
          <section
            className="create-board-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-board-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="create-board-modal__header">
              <div className="create-board-modal__icon" aria-hidden="true">
                <FiPlus size={21} />
              </div>
              <button
                type="button"
                className="create-board-modal__close"
                onClick={closeModal}
                aria-label="Close dialog"
              >
                &times;
              </button>
            </div>

            <h2 id="create-board-modal-title" className="create-board-modal__title">
              Create a board
            </h2>
            <p className="create-board-modal__description">
              Give your ideas a place to live.
            </p>

            <form
              className="create-board-modal__form"
              onSubmit={(e) => {
                e.preventDefault();
                createBoard();
              }}
            >
              <label htmlFor="create-board-title">Board name</label>
              <input
                id="create-board-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={`e.g. ${BOARD_NAME_EXAMPLES[exampleIndex < 0 ? 0 : exampleIndex]}`}
                autoFocus
              />
              {creationError && (
                <p className="create-board-modal__error" role="alert">
                  {creationError}
                </p>
              )}
              <div className="create-board-modal__actions">
                <button
                  type="button"
                  className="create-board-modal__cancel"
                  onClick={closeModal}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="create-board-modal__submit"
                  disabled={!title.trim()}
                >
                  Done
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </>
  );
}
