// PasteBox.jsx
import { useRef, useEffect, useState, forwardRef, useImperativeHandle } from 'react';
import { db } from '../firebase';
import {
  Bytes, doc, collection, addDoc, getDocs, updateDoc, serverTimestamp, increment,
} from 'firebase/firestore';
import { FiPlus} from 'react-icons/fi';
import { AiFillPicture } from "react-icons/ai";

const MAX_FIRESTORE_IMAGE_DATA_URL_CHARS = 850 * 1024;
const MAX_FIRESTORE_IMAGE_BLOB_BYTES = Math.floor((MAX_FIRESTORE_IMAGE_DATA_URL_CHARS - 128) * 3 / 4);
const MAX_FIRESTORE_GIF_BYTES = 950 * 1024;
const MAX_COMPRESSED_IMAGE_DIMENSION = 1920;

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error || new Error('Could not read image'));
  reader.readAsDataURL(blob);
});

const canvasToBlob = (canvas, quality) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('Could not compress image'));
  }, 'image/webp', quality);
});

async function prepareImageForFirestore(source) {
  if (typeof source === 'string' && !source.startsWith('data:image/')) {
    return { src: source, size: null };
  }

  const imageBlob = typeof source === 'string'
    ? await fetch(source).then((response) => response.blob())
    : source;
  const isGif = imageBlob.type.toLowerCase() === 'image/gif'
    || (typeof imageBlob.name === 'string' && imageBlob.name.toLowerCase().endsWith('.gif'));

  if (isGif) {
    if (imageBlob.size > MAX_FIRESTORE_GIF_BYTES) {
      throw new Error('GIF_TOO_LARGE');
    }

    return {
      imageBytes: Bytes.fromUint8Array(new Uint8Array(await imageBlob.arrayBuffer())),
      contentType: 'image/gif',
      size: imageBlob.size,
    };
  }

  if (imageBlob.size <= MAX_FIRESTORE_IMAGE_BLOB_BYTES) {
    const originalDataUrl = await blobToDataUrl(imageBlob);
    if (originalDataUrl.length <= MAX_FIRESTORE_IMAGE_DATA_URL_CHARS) {
      return { src: originalDataUrl, size: imageBlob.size };
    }
  }

  const objectUrl = URL.createObjectURL(imageBlob);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('Could not decode image'));
      element.src = objectUrl;
    });

    const baseScale = Math.min(
      1,
      MAX_COMPRESSED_IMAGE_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight)
    );
    const scales = [baseScale, baseScale * 0.8, baseScale * 0.64];
    const qualities = [0.86, 0.76, 0.66];
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not prepare image canvas');

    for (const scale of scales) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      for (const quality of qualities) {
        const compressedBlob = await canvasToBlob(canvas, quality);
        const dataUrl = await blobToDataUrl(compressedBlob);
        if (dataUrl.length <= MAX_FIRESTORE_IMAGE_DATA_URL_CHARS) {
          return { src: dataUrl, size: compressedBlob.size };
        }
      }
    }

    throw new Error('IMAGE_TOO_LARGE');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

const PasteBox = forwardRef(({ modalIndex, boardId, boardTitle, user, setLastOpenedShort }, ref) => {
  const pasteRef = useRef(null);
  const fileInputRef = useRef(null);

  // UI state
  const [overlayVisible, setOverlayVisible] = useState(false); // overlay + pastebox visible
  const [dragCounter, setDragCounter] = useState(0); // robust drag enter/leave counting
  const [dragActive, setDragActive] = useState(false);
  const [pasteStatus, setPasteStatus] = useState(null);

  // plus button scroll fade
  const [showFab, setShowFab] = useState(true);

  useEffect(() => {
    const handleScroll = () => {
      if (window.scrollY > 5) {
        setShowFab(false); // fade out when scrolling down
      } else {
        setShowFab(true); // fade back in at top
      }
    };

    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);


  // -------------------- image saving / paste handling (unchanged logic) --------------------
  const saveImageToFirestore = async (src) => {
    const imageRef = collection(db, 'boards', boardId, 'images');

    setPasteStatus({ type: 'info', message: 'Preparing image for your board…' });

    try {
      const preparedImage = await prepareImageForFirestore(src);
      const imageData = {
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        rating: null,
        size: preparedImage.size ?? null,
      };
      if (preparedImage.imageBytes) {
        imageData.imageBytes = preparedImage.imageBytes;
        imageData.contentType = preparedImage.contentType;
      } else {
        imageData.src = preparedImage.src;
      }

      const docRef = await addDoc(imageRef, imageData);

      setLastOpenedShort('just now');

      try {
        const boardRef = doc(db, 'boards', boardId);
        await updateDoc(boardRef, 
          { 
            updatedAt: serverTimestamp(),
            picksCount: increment(1) // <--- this increments picksCount by 1
          });
      } catch (err) {
        console.warn('Could not update board.updatedAt or picksCount', err);
      }

      setPasteStatus({ type: 'success', message: 'Image added to your board.' });

      try {
        const collabSnap = await getDocs(collection(db, 'boards', boardId, 'collaborators'));
        const uids = collabSnap.docs
          .map(d => d.id)
          .filter(uid => uid && uid !== user.uid);

        if (uids.length > 0) {
          const payload = {
            type: 'board_activity',
            text: `${user.displayName || 'Someone'} added a pick to ${boardTitle || 'your board'}`,
            createdAt: serverTimestamp(),
            read: false,
            boardId,
            actor: user.uid,
            url: `/board/${boardId}?image=${docRef.id}`,
          };
          await Promise.all(
            uids.map(uid =>
              addDoc(collection(db, 'users', uid, 'notifications'), payload)
            )
          );
        }
      } catch (err) {
        console.warn('Could not create notifications for collaborators', err);
      }
    } catch (err) {
      console.error('Unexpected error saving image:', err);
      const message = err.message === 'GIF_TOO_LARGE'
        ? 'This GIF is too large for a board. Try a smaller GIF.'
        : err.message === 'IMAGE_TOO_LARGE'
          ? 'This image is still too large after compression. Try a smaller image.'
          : 'Could not add that image. Please try again.';
      setPasteStatus({ type: 'error', message });
    }
  };

  // helper: returns true for "likely image" urls (even if no file extension)
  function isLikelyImageUrl(url) {
    if (!url) return false;
    try {
      const u = new URL(url);
      const proxyHosts = /(gstatic\.com|googleusercontent\.com|ggpht\.com|bp\.blogspot\.com|lh3\.googleusercontent\.com|cdn\.instagram\.com)/i;
      if (proxyHosts.test(u.hostname)) return true;
      if (/[?&](imgurl|imgrefurl|q|tbn|source)=/i.test(u.search)) return true;
      if (/\.(jpe?g|png|gif|webp|bmp|svg)(\?.*)?$/i.test(u.pathname + u.search)) return true;
    } catch (e) {}
    return false;
  }

  // PASTE handler (keeps your advanced URL logic)
  // ...existing code...
  // PASTE handler (keeps your advanced URL logic)
  const handlePaste = async (event) => {
    let handled = false;

    if (event.clipboardData && event.clipboardData.items) {
      for (let item of event.clipboardData.items) {
        if (item.type && item.type.indexOf('image') === 0) {
          const file = item.getAsFile();
          if (!file) continue;
          console.log(`📋 Pasted file detected. Size: ${file.size} bytes`);
          await saveImageToFirestore(file);
          handled = true;
        }
      }
    }

    // If we already handled an image file from clipboard items, skip text/url processing
    if (handled) {
      try { event.preventDefault(); } catch (e) {}
      if (event.target) event.target.value = '';
      return;
    }

    const text = (event.clipboardData && event.clipboardData.getData('text')) || '';
    const isDataUrl = text.startsWith('data:image/');
    const isDirectImageLink = /^https?:\/\/.+\.(jpeg|jpg|png|gif|webp)(\?.*)?$/i.test(text);
    const isGoogleAppProxy = /images\.app\.goo\.gl/i.test(text);
    const isGoogleImgresRedirect = /google\.com\/imgres/i.test(text);
    const isBrokenGoogleImageCopy = /google\.com\/url\?sa=i/i.test(text);
    const isLikelyImage = isLikelyImageUrl(text);

    // Handle Google Images "imgres" links: try to extract the real image URL from the imgurl param
    if (isGoogleImgresRedirect) {
      try {
        const u = new URL(text);
        const real = u.searchParams.get('imgurl') || u.searchParams.get('imgrefurl') || u.searchParams.get('q');
        if (real) {
          // decode in case it's encoded and ensure it's an absolute url
          const decoded = decodeURIComponent(real);
          // only attempt if it looks like an image or likely image url
          if (/^data:image\//.test(decoded) || /^https?:\/\//i.test(decoded) || isLikelyImageUrl(decoded)) {
            try {
              await saveImageToFirestore(decoded);
              handled = true;
            } catch (err) {
              console.warn('Failed to import image from imgres imgurl param:', err);
              setPasteStatus({ type: 'error', message: "Couldn't import that Google Images image. Open it in a new tab and copy the image directly." });
              handled = true;
            }
          } else {
            // fallback: inform user how to copy the real image
            setPasteStatus({ type: 'error', message: "That Google Images link redirects. Open the image in a new tab, then copy its image address." });
            handled = true;
          }
        } else {
          // no imgurl param present — show the existing guidance
          setPasteStatus({ type: 'error', message: "That is a Google redirect link. Open the image, then copy the image itself." });
          handled = true;
        }
      } catch (err) {
        console.warn('Error parsing imgres URL:', err);
        setPasteStatus({ type: 'error', message: "Couldn't read that Google Images link. Open the image in a new tab and copy it directly." });
        handled = true;
      }
    } else if (isGoogleAppProxy) {
      setPasteStatus({ type: 'error', message: "Can't use that Google image link. Open the image in a new tab and copy it directly." });
      handled = true;
    } else if (isBrokenGoogleImageCopy) {
      setPasteStatus({ type: 'error', message: "Copy Image or Copy Image Address instead of Copy Link Address." });
      handled = true;
    } else if (isDataUrl) {
      await saveImageToFirestore(text);
      handled = true;
    } else if (isDirectImageLink) {
      await saveImageToFirestore(text);
      handled = true;
    } else if (isLikelyImage) {
      try {
        await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('image failed to load'));
          img.src = text;
        });
        await saveImageToFirestore(text);
        handled = true;
      } catch (err) {
        try {
          await saveImageToFirestore(text);
          handled = true;
        } catch (err2) {
          console.warn('image import failed:', err2);
          setPasteStatus({ type: 'error', message: "Couldn't import that image URL. Open the image in a new tab and copy the image directly." });
          handled = true;
        }
      }
    }

    if (handled) {
      event.preventDefault();
      if (event.target) event.target.value = '';
    } else {
      setPasteStatus({
        type: 'error',
        message: "No usable image came through from the clipboard. Try Choose file, or open the image and copy it again.",
      });
    }
  };
// ...existing code...

  // DROP handler (files or dragged links)
  const handleDrop = async (event) => {
    event.preventDefault();
    let handled = false;

    if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      for (let file of event.dataTransfer.files) {
        if (file.type && file.type.startsWith("image/")) {
          await saveImageToFirestore(file);
          handled = true;
        }
      }
    }

    // ✅ If a file was handled, exit early (prevents double-processing)
    if (handled) {
      setDragActive(false);
      try { event.dataTransfer.clearData(); } catch (e) {}
      return;
    }

   // Only reach here if no file was processed
    const text = event.dataTransfer.getData("text") || "";
    if (text) {
    await handlePaste({ clipboardData: { getData: () => text, items: [] }, preventDefault: () => {}, target: event.target });
      handled = true;
    }

    setDragActive(false);
    try { if (event.dataTransfer) event.dataTransfer.clearData(); } catch (e) {}

    if (handled && event.target) {
      event.target.value = "";
    }
  };

  // -------------------- Smart page-level drag handlers --------------------
  useEffect(() => {
    const onWindowDragEnter = (e) => {
      e.preventDefault();
      // increment counter
      setDragCounter(c => c + 1);
      setDragActive(true);
      setOverlayVisible(true);
    };

    const onWindowDragOver = (e) => {
      e.preventDefault();
      setDragActive(true);
      setOverlayVisible(true);
    };

    const onWindowDragLeave = (e) => {
      e.preventDefault();
      setDragCounter(c => {
        const next = Math.max(0, c - 1);
        if (next === 0) {
          setDragActive(false);
          setOverlayVisible(false);
        }
        return next;
      });
    };

    const onWindowDrop = (e) => {
      // let the specific drop handler manage it via overlay drop
      e.preventDefault();
      setDragCounter(0);
      setDragActive(false);
    };

    window.addEventListener('dragenter', onWindowDragEnter);
    window.addEventListener('dragover', onWindowDragOver);
    window.addEventListener('dragleave', onWindowDragLeave);
    window.addEventListener('drop', onWindowDrop);

    // allow paste while overlayVisible (catch global paste)
    const onWindowPaste = (e) => {
      // if overlay open, only call handlePaste for events NOT coming from our textarea
      if (!overlayVisible) return;
      if (pasteRef.current && (pasteRef.current === e.target || pasteRef.current.contains(e.target))) {
        // textarea will handle this paste — avoid duplication
        return;
      }
      handlePaste(e);
    };
    window.addEventListener('paste', onWindowPaste);

    // keyboard escape to hide overlay
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setOverlayVisible(false);
        setDragActive(false);
        setDragCounter(0);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('dragenter', onWindowDragEnter);
      window.removeEventListener('dragover', onWindowDragOver);
      window.removeEventListener('dragleave', onWindowDragLeave);
      window.removeEventListener('drop', onWindowDrop);
      window.removeEventListener('paste', onWindowPaste);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [overlayVisible]); // overlayVisible in deps so paste binding respects current state

  // click file picker
  const openFilePicker = () => {
    fileInputRef.current?.click();
  };

  // handle file selection via file input
  const handleFileInputChange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      await saveImageToFirestore(f);
    } catch (error) {
      console.error('Could not read selected image:', error);
      setPasteStatus({ type: 'error', message: 'Could not read that image. Please try another file.' });
    } finally {
      e.target.value = '';
    }
  };

  // simple helper to show pastebox (for + Add)
  const revealPastebox = () => {
    setPasteStatus(null);
    setOverlayVisible(true);
    // focus after next tick
    //setTimeout(() => pasteRef.current?.focus?.(), 80);
  };

  // expose methods to parent (openFilePicker & revealPastebox)
  useImperativeHandle(ref, () => ({
    openFilePicker,
    revealPastebox,
  }), [openFilePicker, revealPastebox]);

  // -------------------- Render --------------------
  return (
    <>
      {/* Visible trigger for discoverability */}
      <div style={{
            position: 'fixed',
            bottom: '24px',
            right: '24px',
            zIndex: 1000, // stays above other content
            transition: 'opacity 0.4s ease',
            opacity: modalIndex!=null ? 0 : (showFab ? 1 : 0), // hide when modal open
            pointerEvents: modalIndex != null || !showFab ? 'none' : 'auto', // avoid blocking clicks when hidden
          }}
          onMouseEnter={(e) => (e.currentTarget.style.opacity = 1)}
          onMouseLeave={(e) => (e.currentTarget.style.opacity = 1)}>
        <button
          onClick={revealPastebox}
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

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleFileInputChange}
        />
      </div>

      {/* Overlay + Pastebox (appears on drag or when user clicks + Add) */}
      {overlayVisible && (
        <div
          onClick={() => {
            setOverlayVisible(false);
            setDragActive(false);
            setDragCounter(0);
          }}
          onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
          onDragLeave={(e) => { e.preventDefault(); setDragActive(false); }}
          onDrop={handleDrop}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: dragActive ? 'rgba(12,18,28,0.55)' : 'rgba(12,18,28,0.4)',
            transition: 'background 0.18s ease',
          }}
        >
          <div
            style={{
              width: Math.min(820, window.innerWidth - 48),
              maxWidth: 'calc(100% - 48px)',
              borderRadius: 12,
              padding: 18,
              background: '#0f1720',
              boxShadow: '0 12px 40px rgba(2,6,23,0.6)',
              color: '#e6eef8',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              alignItems: 'stretch'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 18, fontWeight: 700 }}>
                {dragActive ? 'Drop your image to add it' : 'Paste Box'}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={openFilePicker}
                  style={{
                    background: '#1f6feb',
                    color: '#fff',
                    border: 'none',
                    padding: '8px 12px',
                    borderRadius: 8,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    fontWeight: 600,
                    boxShadow: '0 4px 12px rgba(31,111,235,0.3)',
                  }}
                >
                  <AiFillPicture size={20} style={{ marginRight: 6, position: 'relative', top: -1 }} />
                  Choose file
                </button>
              </div>
            </div>

            {pasteStatus && (
              <div
                role={pasteStatus.type === 'error' ? 'alert' : 'status'}
                aria-live={pasteStatus.type === 'error' ? 'assertive' : 'polite'}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '11px 12px',
                  border: `1px solid ${pasteStatus.type === 'error' ? 'rgba(255,154,154,0.28)' : pasteStatus.type === 'success' ? 'rgba(117,220,168,0.25)' : 'rgba(130,190,255,0.25)'}`,
                  borderRadius: 9,
                  background: pasteStatus.type === 'error' ? 'rgba(111,31,31,0.34)' : pasteStatus.type === 'success' ? 'rgba(29,91,67,0.38)' : 'rgba(43,95,168,0.34)',
                  color: '#f3f7fb',
                  fontSize: 13,
                  lineHeight: 1.45,
                }}
              >
                <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                  {pasteStatus.message}
                </span>
                <button
                  type="button"
                  onClick={() => setPasteStatus(null)}
                  aria-label="Dismiss message"
                  style={{
                    flexShrink: 0,
                    padding: '2px 6px',
                    border: 0,
                    borderRadius: 5,
                    background: 'transparent',
                    color: 'inherit',
                    fontSize: 18,
                    lineHeight: 1,
                    cursor: 'pointer',
                  }}
                >
                  ×
                </button>
              </div>
            )}

            <textarea
              ref={pasteRef}
              className="my-textarea-input"
              placeholder="Click here to Paste anything..."
              onPaste={handlePaste}
              onDrop={handleDrop}
              onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
              onDragLeave={(e) => { e.preventDefault(); setDragActive(false); }}
              rows={4}
              style={{
                display: 'block',
                width: '100%',
                height: dragActive ? '150px' : '60px',
                maxHeight: '220px',
                border: dragActive ? '2px solid rgba(100, 149, 237, 0.95)' : '2px dashed rgba(255,255,255,0.06)',
                background: 'linear-gradient(90deg,#111827,#0b1220)',
                fontSize: '15px',
                marginBottom: '0',
                padding: '12px',
                borderRadius: '10px',
                boxSizing: 'border-box',
                transition: 'height 0.25s ease, border 0.12s ease',
                color: '#e6eef8',
                outline: 'none',
                resize: 'none'
              }}
            />

            <div style={{ fontSize: 13, color: '#9fb0c9' }}>
              Tip: You can also drop images directly anywhere on this page, even without this box.
            </div>
          </div>
        </div>
      )}
    </>
  );
});

export default PasteBox;
