import React, { useState, useRef, useEffect, useCallback } from 'react';
import { PageHeader } from './ui/PageHeader';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { useGranularPermissions } from '../lib/useGranularPermissions';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useEntitlements, isFreeTierOnly, getStorageLimitBytes } from '../lib/subscription';
import { AppFolder, AppFile } from '../types';
import { parsePdf } from '../lib/pdfParser';
import { parseBankStatement, type BankTxn } from '../lib/bankImport';
import { loadReconcileRules, saveReconcileRules, matchTransaction, DEFAULT_RECONCILE_RULES, type ReconcileRule } from '../lib/reconcileRules';
import { supabase } from '../lib/supabase';
import { storageBucket } from '../lib/r2Storage';
import { downloadWithCache, evictCachedFile } from '../db/storageCache';
import imageCompression from 'browser-image-compression';
import { 
  Folder, FolderOpen, Upload, Trash2, Edit2, 
  Check, X, FileText, Download, Plus, File, AlertTriangle, Eye, Camera, Lock 
} from 'lucide-react';
import { AttachmentViewer } from './AttachmentViewer';
import { Modal } from './ui/Modal';

export interface StagedFile {
  id: string;
  name: string;
  originalName: string;
  type: string;
  size: number;
  content: string; // base64 representation
  description: string;
}

// ---- Page scoping: Income / Expense / Other Files are fully stand-alone. ----
// Each folder belongs to exactly one page, so files uploaded on one page are
// never visible on another.
type FileCategory = 'income' | 'expense' | 'other';
const CATEGORY_DEFAULT_TYPE: Record<FileCategory, NonNullable<AppFolder['type']>> = {
  income: 'revenue', expense: 'expense', other: 'other',
};
const CATEGORY_DEFAULT_NAME: Record<FileCategory, string> = {
  income: 'Revenue', expense: 'Expense', other: 'Other',
};
const SYSTEM_DEFAULT_TYPES = new Set<string>(['revenue', 'expense', 'other']);

/** Which Upload Files page a folder belongs to. Legacy 'custom' folders go to Other. */
const folderCategory = (folder: AppFolder): FileCategory => {
  const t = String(folder.type || '');
  if (t === 'revenue' || t === 'custom:income') return 'income';
  if (t === 'expense' || t === 'custom:expense') return 'expense';
  return 'other';
};

/** Only the page's built-in Revenue / Expense / Other folder is protected; every added folder is deletable. */
const isSystemDefaultFolder = (folder: AppFolder) =>
  !!folder.isDefault && SYSTEM_DEFAULT_TYPES.has(String(folder.type || ''));

export function FileManager() {
  const { canAction: canFilesAction, canDropdownOption: canFilesDropdown } = useGranularPermissions('files');
  const canDelete = usePermission('delete_transactions') && canFilesAction('delete');
  // Folder creation is an Add action, not a file-upload dropdown action.
  // A user who can manage folders should still see New Folder even if the
  // separate Upload file dropdown permission is disabled.
  const canAddFolders = canFilesAction('add');
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const entitlements = useEntitlements();
  const freeTierOnly = isFreeTierOnly(entitlements, isAdmin);
  const storageLimitBytes = getStorageLimitBytes(entitlements, isAdmin);
  const canAddFiles = !freeTierOnly && canFilesAction('add') && canFilesDropdown('file_action', 'upload');
  const canEditFiles = canFilesAction('edit');
  const canDownloadFiles = canFilesAction('download') && canFilesDropdown('file_action', 'download');

  const { clients, currentClient, saveFolder, deleteFolder, saveFile, deleteFile, showToast } = useAccounting();
  // Account-wide pooled storage across all client workspaces (prevents 10x multiplication on Practice plans)
  const allWorkspaces = Object.values(clients || {});
  const usedStorageBytes = (allWorkspaces.length > 0 ? allWorkspaces : currentClient ? [currentClient] : []).reduce(
    (acc, client: any) =>
      acc +
      (client?.files || []).reduce((sum: number, f: any) => sum + (Number(f.size) || 0), 0) +
      // M-02: transaction attachments (sales + purchases) count toward the pooled quota too
      [...(client?.sales || []), ...(client?.purchases || [])].reduce(
        (sum: number, t: any) => sum + (Number(t?.attachment?.size) || 0),
        0,
      ),
    0,
  );
  const storageFull = storageLimitBytes !== null && storageLimitBytes > 0 && usedStorageBytes >= storageLimitBytes;
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [newFolderName, setNewFolderName] = useState('');
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [stagedFiles, setStagedFiles] = useState<StagedFile[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [viewingFile, setViewingFile] = useState<AppFile | null>(null);
  // ---- Camera capture (header Take Photo button) ----
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraBusy, setCameraBusy] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  // The active folder is resolved after the early `return null` below, so it
  // cannot appear in any hook dependency array (Temporal Dead Zone). Mirror
  // an "ensure active folder exists and return its id" function into a ref so
  // the camera auto-upload closure always targets the current page's folder.
  const ensureActiveFolderRef = useRef<() => Promise<string>>(async () => '');

  // ---- Page category (Income / Expense / Other Files) ----
  // Declared before the early return so hook order stays stable.
  const location = useLocation();
  const pathSeg = location.pathname.split('/').filter(Boolean).pop() || '';
  const fixedCategory: FileCategory | null = pathSeg === 'income' || pathSeg === 'expense' || pathSeg === 'other' ? pathSeg : null;
  const [filesCategory, setFilesCategory] = useState<FileCategory>(() => {
    const saved = sessionStorage.getItem('filesCategory');
    return saved === 'income' || saved === 'expense' || saved === 'other' ? saved : 'income';
  });
  const activeCategory: FileCategory = fixedCategory || filesCategory;
  // Switching page resets the folder selection and any staged uploads so
  // nothing carries over between Income / Expense / Other Files.
  useEffect(() => {
    setSelectedFolderId('');
    setStagedFiles([]);
    setEditingFolderId(null);
  }, [activeCategory, currentClient?.id]);

  // ---- T019: bank statement import + auto-match reconciliation ----
  const [bankTxns, setBankTxns] = useState<BankTxn[]>([]);
  const bankFileRef = useRef<HTMLInputElement>(null);
  const headerFileRef = useRef<HTMLInputElement>(null);

  const stopCameraStream = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
  }, []);

  // Attach the live stream to the <video> element once the modal mounts.
  // No stream-stopping cleanup here: the previous version stopped the feed
  // via a stale `cameraOpen` closure during the false→true transition (the
  // old cleanup ran with cameraOpen=false and killed the stream right before
  // it was attached → black screen). Teardown lives in closeCamera() + the
  // unmount effect below.
  useEffect(() => {
    if (cameraOpen && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [cameraOpen]);

  // Clean up the camera stream when the component unmounts.
  useEffect(() => () => stopCameraStream(), [stopCameraStream]);

  // Auto-upload a single captured photo directly into the active folder,
  // bypassing the staging queue (used by both the in-app camera and the
  // native capture="environment" fallback).
  const autoUploadPhoto = useCallback(async (file: File) => {
    if (!currentClient) return;
    if (!canAddFiles) { showToast('You do not have permission to upload files.'); return; }
    if (storageFull) { showToast('Storage quota reached. Add a +10 GB Storage Pack in Plan & Billing.'); return; }
    let compressed = file;
    if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') {
      try {
        compressed = await imageCompression(file, {
          maxSizeMB: 0.25, maxWidthOrHeight: 1600, useWebWorker: true, initialQuality: 0.78,
        });
      } catch { compressed = file; }
    }
    if (storageLimitBytes !== null && usedStorageBytes + compressed.size > storageLimitBytes) {
      showToast('This photo exceeds your plan storage quota. Upgrade storage in Plan & Billing.');
      return;
    }
    if (compressed.size > 800 * 1024) {
      showToast('Photo too large (max 800KB after compression)');
      return;
    }
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = e => resolve(e.target?.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(compressed);
    });
    const id = 'file_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
    const stamp = new Date().toLocaleString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/[\/:]/g, '-');
    const name = `Photo_${stamp}.jpg`;
    const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '_');
    let targetFolderId: string;
    try {
      targetFolderId = await ensureActiveFolderRef.current();
    } catch (err) {
      console.error(err);
      showToast('Could not prepare the destination folder');
      return;
    }
    const storagePath = `${currentClient.id}/${id}/${Date.now().toString(36)}-${safeName}`;
    const comma = base64.indexOf(',');
    const b64 = comma >= 0 ? base64.slice(comma + 1) : base64;
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/jpeg' });
    const { error: uploadError } = await storageBucket('client-files').upload(storagePath, blob, {
      contentType: 'image/jpeg', cacheControl: 'private, max-age=31536000, immutable', upsert: false,
    });
    if (uploadError) {
      console.error(uploadError);
      showToast('Camera photo upload failed');
      return;
    }
    await saveFile({
      id, name, type: 'image/jpeg', size: compressed.size, uploadedAt: new Date().toISOString(),
      folderId: targetFolderId, storagePath, description: 'Captured with camera',
    });
    showToast('Photo captured & uploaded automatically');
  }, [canAddFiles, currentClient, saveFile, showToast, storageFull, storageLimitBytes, usedStorageBytes]);

  // Open the camera. On touch devices (phones/tablets) the native
  // capture="environment" input opens the system camera app instantly — that
  // is the most reliable "auto-open camera" experience on mobile, so we use
  // it directly there. On desktop we use getUserMedia for a live-preview
  // modal, trying rear→front→any camera, with a 6s timeout so a hung
  // permission prompt never leaves the button looking dead.
  // Open the camera. ALWAYS try getUserMedia first (works on desktop and
  // mobile in modern browsers) — the old isTouchDevice shortcut was opening
  // a file picker on touchscreen Windows laptops. 3s timeout per constraint
  // so a hung permission prompt falls back fast to the native picker.
  const openCamera = useCallback(async () => {
    if (!canAddFiles) { showToast('You do not have permission to upload files.'); return; }
    if (cameraBusy) return;
    setCameraBusy(true);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        cameraInputRef.current?.click();
        return;
      }
      const constraints: MediaStreamConstraints[] = [
        { video: { facingMode: 'environment' }, audio: false },
        { video: { facingMode: 'user' }, audio: false },
        { video: true, audio: false },
      ];
      let stream: MediaStream | null = null;
      for (const c of constraints) {
        try {
          const withTimeout = Promise.race([
            navigator.mediaDevices.getUserMedia(c),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000)),
          ]);
          stream = await withTimeout;
          break;
        } catch {
          // try the next constraint set
        }
      }
      if (stream) {
        streamRef.current = stream;
        setCameraOpen(true);
      } else {
        // getUserMedia failed (permission denied, no camera, or timeout).
        // Fall back to the native picker and tell the user why.
        showToast('Camera access needed — allow permission to skip this picker');
        cameraInputRef.current?.click();
      }
    } finally {
      setCameraBusy(false);
    }
  }, [cameraBusy, canAddFiles, showToast]);

  const closeCamera = useCallback(() => {
    stopCameraStream();
    setCameraOpen(false);
  }, [stopCameraStream]);

  // Snap the current video frame, close the camera, and auto-upload.
  const captureAndUpload = useCallback(async () => {
    const video = videoRef.current;
    if (!video || cameraBusy) return;
    setCameraBusy(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 1280;
      canvas.height = video.videoHeight || 720;
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      closeCamera();
      if (blob) {
        const file = new File([blob], `camera_${Date.now()}.jpg`, { type: 'image/jpeg' });
        await autoUploadPhoto(file);
      }
    } finally {
      setCameraBusy(false);
    }
  }, [canAddFiles, cameraBusy, closeCamera, autoUploadPhoto, showToast]);

  // Native camera-input fallback (mobile) — auto-upload, no staging.
  const handleCameraFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) autoUploadPhoto(file);
  };

  if (!currentClient) return null;

  const allFolders: AppFolder[] = currentClient.folders || [];
  const files = currentClient.files || [];

  // Older client records were created with an empty "BIR Registration"
  // folder by default. It is only kept for clients that actually have a
  // COR / 2303 (or any file) stored in it.
  const isUnusedBirRegistrationFolder = (folder: AppFolder) =>
    folder.name === 'BIR Registration' && !files.some(f => f.folderId === folder.id);

  // Folders that belong to the current page only.
  const categoryFolders = allFolders.filter(
    f => folderCategory(f) === activeCategory && !isUnusedBirRegistrationFolder(f)
  );

  // Each page always has its own built-in folder. If the client doesn't have
  // one yet (e.g. "Other"), show a client-scoped placeholder that is
  // persisted on first upload / rename.
  const persistedDefault = categoryFolders.find(
    f => isSystemDefaultFolder(f) && f.type === CATEGORY_DEFAULT_TYPE[activeCategory]
  );
  const defaultFolder: AppFolder = persistedDefault || {
    id: `${currentClient.id}_folder_${activeCategory}`,
    name: CATEGORY_DEFAULT_NAME[activeCategory],
    isDefault: true,
    type: CATEGORY_DEFAULT_TYPE[activeCategory],
  };
  const folders: AppFolder[] = [defaultFolder, ...categoryFolders.filter(f => f.id !== defaultFolder.id)];

  // Active folder selection fallback (always within the current page)
  const activeFolder = folders.find(f => f.id === selectedFolderId) || defaultFolder;
  const activeFolderId = activeFolder.id;

  /** Make sure the active folder exists in the database before files reference it. */
  const ensureActiveFolder = async (): Promise<string> => {
    if (!allFolders.some(f => f.id === activeFolder.id)) {
      await saveFolder(activeFolder);
    }
    return activeFolder.id;
  };
  ensureActiveFolderRef.current = ensureActiveFolder;

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAddFolders) { showToast('You do not have permission to add file folders.'); return; }
    if (!newFolderName.trim()) return;

    const newFolder: AppFolder = {
      id: 'folder_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      name: newFolderName.trim(),
      isDefault: false,
      // Scope the folder to the page it was created on.
      type: `custom:${activeCategory}` as AppFolder['type'],
    };

    try {
      await saveFolder(newFolder);
    } catch (err) {
      console.error('Folder creation failed:', err);
      const error = err && typeof err === 'object' ? err as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown } : {};
      const detail = [error.message, error.details, error.hint]
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .join(' — ');
      const code = typeof error.code === 'string' && error.code ? ` (${error.code})` : '';
      showToast(`Could not create folder${code}${detail ? `: ${detail}` : '. Check the browser console for details.'}`);
      return;
    }
    setNewFolderName('');
    setSelectedFolderId(newFolder.id);
    showToast(`Created folder "${newFolder.name}"`);
  };

  const handleStartRename = (folder: AppFolder) => {
    if (!canEditFiles) return;
    setEditingFolderId(folder.id);
    setEditingFolderName(folder.name);
  };

  const handleCancelRename = () => {
    setEditingFolderId(null);
    setEditingFolderName('');
  };

  const handleSaveRename = async (folderId: string) => {
    if (!canEditFiles) { showToast('You do not have permission to rename folders.'); return; }
    if (!editingFolderName.trim()) return;

    const folder = folders.find(f => f.id === folderId);
    if (!folder) return;
    await saveFolder({ ...folder, name: editingFolderName.trim() });
    setEditingFolderId(null);
    setEditingFolderName('');
    showToast('Folder renamed successfully');
  };

  const [pendingDeleteFolder, setPendingDeleteFolder] = useState<{ folder: AppFolder; fileCount: number } | null>(null);

  const handleDeleteFolder = (folder: AppFolder) => {
    if (!canDelete) { showToast('You do not have permission to delete folders.'); return; }
    if (isSystemDefaultFolder(folder)) {
      showToast('Default folders cannot be deleted');
      return;
    }
    const fileCount = files.filter(f => f.folderId === folder.id).length;
    setPendingDeleteFolder({ folder, fileCount });
  };

  const confirmDeleteFolder = async () => {
    if (!pendingDeleteFolder) return;
    const { folder } = pendingDeleteFolder;
    setPendingDeleteFolder(null);

    // Delete normalized folder metadata. app_files.folder_id uses ON DELETE SET NULL;
    // remove the associated files explicitly below so the UI semantics stay unchanged.
    const filesInFolder = files.filter(f => f.folderId === folder.id);
    try {
      for (const file of filesInFolder) {
        if (file.storagePath) {
          const { error } = await storageBucket('client-files').remove([file.storagePath]);
          evictCachedFile(file.storagePath).catch(() => {});
          if (error) console.warn('Storage file deletion failed:', error);
        }
        await deleteFile(file.id);
      }
      await deleteFolder(folder.id);
    } catch (err) {
      console.error('Folder deletion failed:', err);
      showToast(`Could not delete folder "${folder.name}"`);
      return;
    }

    // Fall back to this page's default folder if the deleted folder was active
    if (selectedFolderId === folder.id) {
      setSelectedFolderId('');
    }
    showToast(`Deleted folder "${folder.name}" and any files inside`);
  };

  // File processing supporting image compression, Base64 conversion and staging
  const SAFE_UPLOAD_MIME_ALLOWLIST = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
    'text/csv',
    'text/plain',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ]);
  const BLOCKED_UPLOAD_EXT_RE = /\.(html?|svg|xml|xhtml|js|mjs|cjs|ts|php|exe|bat|cmd|sh|ps1|msi|dll|jar|vbs)$/i;
  const ALLOWED_UPLOAD_EXT_RE = /\.(jpe?g|png|webp|gif|pdf|csv|txt|xlsx?|docx?)$/i;

  const processFiles = async (fileList: FileList) => {
    const validFiles: File[] = [];
    let sizeError = false;
    let typeError = false;

    for (const originalFile of Array.from(fileList)) {
      const mimeLower = (originalFile.type || '').split(';')[0].trim().toLowerCase();
      const nameLower = originalFile.name || '';
      const isBlockedExt = BLOCKED_UPLOAD_EXT_RE.test(nameLower);
      const isAllowedType = mimeLower
        ? SAFE_UPLOAD_MIME_ALLOWLIST.has(mimeLower)
        : ALLOWED_UPLOAD_EXT_RE.test(nameLower);
      if (isBlockedExt || !isAllowedType) {
        typeError = true;
        continue;
      }
      let file = originalFile;

      // Compress browser-supported images before storing them. This keeps
      // uploads small enough for efficient Postgres JSONB storage/sync.
      if (originalFile.type.startsWith('image/') && originalFile.type !== 'image/svg+xml') {
        try {
          file = await imageCompression(originalFile, {
            maxSizeMB: 0.25,
            maxWidthOrHeight: 1600,
            useWebWorker: true,
            initialQuality: 0.78,
          });
        } catch {
          // Fall back to the original image if compression is unavailable.
          file = originalFile;
        }
      }

      // Guide to keep files under 800KB for efficient Postgres JSONB storage.
      if (file.size > 800 * 1024) {
        sizeError = true;
      } else {
        validFiles.push(file);
      }
    }

    if (typeError) {
      showToast('Unsupported or unsafe file type skipped (allowed: PDF, JPG, PNG, WebP, GIF, CSV, Excel, Word, TXT)');
    }
    if (sizeError) {
      showToast('Some files skipped (Max limit 800KB per file for database sync)');
    }

    if (validFiles.length === 0) return;

    let readCount = 0;
    const newlyStaged: StagedFile[] = [];

    validFiles.forEach(file => {
      const reader = new FileReader();
      reader.onload = async (event) => {
        const base64Content = event.target?.result as string;
        let description = '';

        if (file.type === 'application/pdf') {
          try {
            const parsed = await parsePdf(file);
            description = parsed.text
              ? `PDF: ${parsed.pageCount} page(s). Extracted text: ${parsed.text.slice(0, 500)}`
              : `PDF: ${parsed.pageCount} page(s). No selectable text found.`;
          } catch {
            description = 'PDF uploaded; text extraction was not available for this document.';
          }
        }

        newlyStaged.push({
          id: 'stage_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
          name: file.name,
          originalName: file.name,
          type: file.type || 'application/octet-stream',
          size: file.size,
          content: base64Content,
          description
        });

        readCount++;
        if (readCount === validFiles.length) {
          setStagedFiles(prev => [...prev, ...newlyStaged]);
          showToast(`Staged ${validFiles.length} file(s) for review`);
        }
      };
      reader.readAsDataURL(file);
    });
  };

  const handleConfirmUpload = async () => {
    if (!canAddFiles) { showToast('You do not have permission to upload files.'); return; }
    if (stagedFiles.length === 0) return;

    // Enforce storage quota BEFORE uploading objects to R2 so failed batches never leave orphans.
    const batchBytes = stagedFiles.reduce((s, f) => s + (Number(f.size) || 0), 0);
    if (storageLimitBytes !== null && (storageLimitBytes <= 0 || usedStorageBytes + batchBytes > storageLimitBytes)) {
      showToast('Upload exceeds your plan storage quota. Upgrade or add a +10 GB Storage Pack in Plan & Billing.');
      return;
    }

    let targetFolderId: string;
    try {
      targetFolderId = await ensureActiveFolder();
    } catch (err) {
      console.error(err);
      showToast('Could not prepare the destination folder');
      return;
    }

    const newFiles: AppFile[] = [];
    const uploadedPaths: string[] = [];
    try {
      for (const sf of stagedFiles) {
        const id = 'file_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
        const name = sf.name.trim() || sf.originalName;
        const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '_');
        const storagePath = `${currentClient.id}/${id}/${Date.now().toString(36)}-${safeName}`;
        const comma = sf.content.indexOf(',');
        const base64 = comma >= 0 ? sf.content.slice(comma + 1) : sf.content;
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: sf.type || 'application/octet-stream' });
        const { error: uploadError } = await storageBucket('client-files').upload(storagePath, blob, {
          contentType: sf.type || 'application/octet-stream',
          cacheControl: 'private, max-age=31536000, immutable',
          upsert: false,
        });
        if (uploadError) throw uploadError;
        uploadedPaths.push(storagePath);
        newFiles.push({
          id, name, type: sf.type, size: sf.size, uploadedAt: new Date().toISOString(),
          folderId: targetFolderId, storagePath, description: sf.description.trim() || undefined
        });
      }

      for (const file of newFiles) {
        await saveFile(file);
      }
      setStagedFiles([]);
      showToast(`Successfully uploaded ${newFiles.length} file(s)`);
    } catch (err) {
      console.error('File upload failed, rolling back R2 objects:', err);
      if (uploadedPaths.length > 0) {
        await storageBucket('client-files').remove(uploadedPaths).catch(() => {});
      }
      showToast(err instanceof Error ? err.message : 'Upload failed. Please try again.');
    }
  };

  const handleCancelStaging = () => {
    setStagedFiles([]);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      processFiles(e.target.files);
    }
  };

  // Drag and Drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processFiles(e.dataTransfer.files);
    }
  };

  const handleDownloadFile = async (file: AppFile) => {
    if (!canDownloadFiles) { showToast('You do not have permission to download files.'); return; }
    try {
      if (file.storagePath) {
        // Dexie blob cache first; signed-URL fetch only on miss (signed URLs
        // rotate per request, so CDN caching is near-useless for them — local
        // cache makes repeat downloads free).
        const blob = await downloadWithCache(file.storagePath, 60);
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url; link.download = file.name; document.body.appendChild(link); link.click();
        document.body.removeChild(link); URL.revokeObjectURL(url);
        return;
      }
      if (file.content) {
        const link = document.createElement('a'); link.href = file.content; link.download = file.name;
        document.body.appendChild(link); link.click(); document.body.removeChild(link);
      }
    } catch (e) {
      console.error(e); showToast('Error downloading file');
    }
  };

  const handleDeleteFile = async (fileId: string) => {
    if (!canDelete) { showToast('You do not have permission to delete files.'); return; }
    const fileToDelete = files.find(f => f.id === fileId);
    if (fileToDelete?.storagePath) {
      const { error } = await storageBucket('client-files').remove([fileToDelete.storagePath]);
      evictCachedFile(fileToDelete.storagePath).catch(() => {});
      if (error) console.warn('Storage file deletion failed:', error);
    }
    await deleteFile(fileId);
    showToast('File removed successfully');
  };

  const formatBytes = (bytes: number) => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  const activeFolderFiles = files.filter(f => f.folderId === activeFolderId);

  const reconcileRules: ReconcileRule[] = DEFAULT_RECONCILE_RULES;
  const handleBankFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const txns = parseBankStatement(file.name, text);
      setBankTxns(txns);
      showToast(`Imported ${txns.length} bank transactions`);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="w-full flex flex-col">
      <PageHeader
        title="Document & Receipt Vault"
        icon={<FolderOpen className="text-blue-500" />}
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => headerFileRef.current?.click()}
              disabled={!canAddFiles}
              className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl text-xs font-bold shadow-sm transition-all"
              title="Browse and upload files"
            >
              <Upload className="w-4 h-4" />
              <span className="hidden sm:inline">Upload</span>
            </button>
            <button
              type="button"
              onClick={openCamera}
              disabled={cameraBusy || !canAddFiles}
              className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:opacity-60 disabled:cursor-wait text-white rounded-xl text-xs font-bold shadow-sm shadow-emerald-500/20 transition-all"
              title="Open camera to capture a receipt/document and upload automatically"
            >
              <Camera className={`w-4 h-4 ${cameraBusy ? 'animate-pulse' : ''}`} />
              <span className="hidden sm:inline">{cameraBusy ? 'Opening camera…' : 'Take Photo'}</span>
            </button>
          </div>
        }
      />
      <input ref={headerFileRef} type="file" multiple accept=".jpg,.jpeg,.png,.webp,.gif,.pdf,.csv,.txt,.xls,.xlsx,.doc,.docx" onChange={handleFileChange} className="hidden" />
      {freeTierOnly && (
        <div className="mx-4 md:mx-6 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-900 dark:text-amber-200">
            <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span><strong>File &amp; receipt uploads require a paid plan.</strong> Existing uploaded files remain viewable and downloadable.</span>
          </div>
          <button
            type="button"
            onClick={() => navigate('/plan-billing')}
            className="shrink-0 px-3 py-1.5 text-xs font-bold rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 transition-colors cursor-pointer"
          >
            Upgrade Plan
          </button>
        </div>
      )}
      {!freeTierOnly && storageLimitBytes !== null && storageLimitBytes > 0 && (
        <div className="mx-4 md:mx-6 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/70 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-3 flex-1 min-w-[200px]">
            <span className="font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
              Storage: {(usedStorageBytes / (1024 * 1024)).toFixed(1)} MB / {(storageLimitBytes / (1024 * 1024 * 1024)).toFixed(0)} GB
            </span>
            <div className="flex-1 h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden max-w-xs">
              <div
                className={`h-full rounded-full transition-all ${usedStorageBytes / storageLimitBytes > 0.85 ? 'bg-amber-500' : 'bg-cyan-600'}`}
                style={{ width: `${Math.min(100, Math.round((usedStorageBytes / storageLimitBytes) * 100))}%` }}
              />
            </div>
            <span className="text-[11px] text-slate-400 hidden sm:inline">Receipts auto-compressed</span>
          </div>
          {usedStorageBytes / storageLimitBytes > 0.75 && (
            <button
              type="button"
              onClick={() => navigate('/plan-billing')}
              className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              Add +10 GB (₱299/mo)
            </button>
          )}
        </div>
      )}
      {!fixedCategory && (
      <div className="px-4 md:px-6 pt-4 flex flex-wrap gap-2">
        {([['income','Income Files'],['expense','Expense Files'],['other','Other Files']] as const).map(([key,label]) => (
          <button key={key} onClick={() => { setFilesCategory(key); sessionStorage.setItem('filesCategory', key); }}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all border ${activeCategory === key ? 'bg-blue-600 text-white border-blue-600' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-blue-300'}`}>
            {label}
          </button>
        ))}
      </div>
      )}
      <div className="p-4 md:p-6 flex-1">
      {/* T019: Bank import + auto-match inbox */}
      <div className="mb-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-4 hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Bank Statement Import</div>
            <div className="text-[11px] text-slate-400">Upload CSV / OFX — transactions auto-matched to account titles by keyword rules.</div>
          </div>
          <button type="button" onClick={() => bankFileRef.current?.click()} className="inline-flex items-center gap-2 px-3 py-2 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-700 text-white">
            <Upload className="w-3.5 h-3.5" /> Import Bank Statement
          </button>
          <input ref={bankFileRef} type="file" accept=".csv,.ofx,.qbo,.txt" className="hidden" onChange={handleBankFile} />
        </div>
        {bankTxns.length > 0 && (
          <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-100 dark:bg-slate-800 text-slate-500 uppercase sticky top-0">
                <tr><th className="text-left px-3 py-2">Date</th><th className="text-left px-3 py-2">Description</th><th className="text-right px-3 py-2">Amount</th><th className="text-left px-3 py-2">Suggested Account</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {bankTxns.slice(0, 50).map(t => {
                  const match = matchTransaction(t.description, reconcileRules);
                  return (
                    <tr key={t.id} className="hover:bg-white dark:hover:bg-slate-800/50">
                      <td className="px-3 py-1.5 font-mono text-slate-500">{t.date}</td>
                      <td className="px-3 py-1.5 text-slate-700 dark:text-slate-200 max-w-[240px] truncate">{t.description}</td>
                      <td className={`px-3 py-1.5 text-right font-mono font-bold ${t.amount >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>{t.amount >= 0 ? '+' : ''}₱{Math.abs(t.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                      <td className="px-3 py-1.5">{match ? <span className="inline-block px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 text-[10px] font-bold">{match.accountTitle}</span> : <span className="text-slate-300 text-[10px]">— uncategorized —</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="flex flex-col md:flex-row gap-6 min-h-[500px]">
        {/* Left Side: Folder Management */}
        <div className="w-full md:w-80 shrink-0 border-r border-slate-100 dark:border-slate-800 pr-0 md:pr-6 flex flex-col gap-6">
          <div>
            <h4 className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider mb-3">
              Folders
            </h4>
            
            <div className="flex flex-col gap-1.5 max-h-[300px] overflow-y-auto custom-scrollbar">
              {folders.map(folder => {
                const isSelected = folder.id === activeFolderId;
                const isEditing = editingFolderId === folder.id;
                const folderFileCount = files.filter(f => f.folderId === folder.id).length;

                return (
                  <div
                    key={folder.id}
                    className={`group flex items-center justify-between p-3 rounded-xl transition-all ${
                      isSelected 
                        ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400' 
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {isEditing ? (
                      <div className="flex items-center gap-1.5 w-full">
                        <input
                          type="text"
                          value={editingFolderName}
                          onChange={(e) => setEditingFolderName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveRename(folder.id);
                            if (e.key === 'Escape') handleCancelRename();
                          }}
                          className="flex-1 text-xs px-2 py-1 border border-blue-400 dark:border-blue-600 rounded bg-white dark:bg-slate-800 focus:outline-none"
                          autoFocus
                        />
                        <button 
                          onClick={() => handleSaveRename(folder.id)}
                          className="p-1 hover:bg-blue-100 dark:hover:bg-blue-900 rounded text-emerald-600"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button 
                          onClick={handleCancelRename}
                          className="p-1 hover:bg-red-100 dark:hover:bg-red-950/30 rounded text-red-500"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          onClick={() => setSelectedFolderId(folder.id)}
                          className="flex items-center gap-2.5 flex-1 min-w-0"
                        >
                          {isSelected ? (
                            <FolderOpen className="w-4 h-4 shrink-0 text-blue-500" />
                          ) : (
                            <Folder className="w-4 h-4 shrink-0 text-slate-400 dark:text-slate-500 group-hover:text-slate-500" />
                          )}
                          <span className="text-sm font-semibold truncate text-left">
                            {folder.name}
                          </span>
                          <span className="text-[10px] bg-slate-200 dark:bg-slate-800 dark:text-slate-400 text-slate-500 px-1.5 py-0.5 rounded-full shrink-0">
                            {folderFileCount}
                          </span>
                        </button>

                        <div className="flex items-center gap-1 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition-opacity ml-2">
                          <button
                            onClick={() => handleStartRename(folder)} disabled={!canEditFiles}
                            className="p-1 hover:bg-slate-200 dark:hover:bg-slate-700 rounded text-slate-500 dark:text-slate-400"
                            title="Rename folder"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          {!isSystemDefaultFolder(folder) && (
                            <button
                              onClick={() => handleDeleteFolder(folder)}
                              disabled={!canDelete}
                              className="p-1 hover:bg-red-50 dark:hover:bg-red-950/20 rounded text-red-500 disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed"
                              title={canDelete ? 'Delete folder and files' : 'Delete Transactions permission not granted'}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {canAddFolders && <form onSubmit={handleCreateFolder} className="mt-auto pt-4 border-t border-slate-100 dark:border-slate-800">
            <h5 className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider mb-2">
              New Folder
            </h5>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Folder name"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                className="form-input flex-1 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={!newFolderName.trim()}
                className="p-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl disabled:opacity-50 transition-all flex items-center justify-center shrink-0"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </form>}
        </div>

        {/* Right Side: Active Folder Contents & Upload Engine */}
        <div className="flex-1 flex flex-col gap-6">
          <div>
            <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
              <span>{activeFolder?.name && /\bfolder$/i.test(activeFolder.name.trim()) ? activeFolder.name : `${activeFolder?.name || ''} Folder`}</span>
              {activeFolder && isSystemDefaultFolder(activeFolder) && (
                <span className="text-[10px] bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-400 border border-indigo-100 dark:border-indigo-900 px-2 py-0.5 rounded-full font-bold uppercase tracking-wider">
                  Default
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
              Store internal documents, payment vouchers, scanned invoices, or audit files under this folder.
            </p>
          </div>

          {/* Interactive Drag & Drop Box OR Staging Editor */}
          {stagedFiles.length > 0 ? (
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-blue-100 dark:border-blue-900/40 p-5 rounded-3xl flex flex-col gap-4">
              <div className="flex items-center justify-between border-b border-slate-200/60 dark:border-slate-800 pb-2.5">
                <div>
                  <h4 className="font-bold text-sm text-slate-800 dark:text-slate-100 flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
                    Configure File Uploads ({stagedFiles.length})
                  </h4>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                    Rename your files and provide optional metadata before saving to this folder.
                  </p>
                </div>
                <button
                  onClick={handleCancelStaging}
                  className="text-xs text-slate-400 dark:text-slate-500 hover:text-red-500 font-bold transition-all"
                >
                  Clear Queue
                </button>
              </div>

              <div className="flex flex-col gap-3.5 max-h-[300px] overflow-y-auto custom-scrollbar pr-1">
                {stagedFiles.map((sf, index) => (
                  <div key={sf.id} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-4 rounded-2xl flex flex-col gap-3 relative">
                    <div className="absolute top-3 right-3">
                      <button
                        type="button"
                        onClick={() => setStagedFiles(stagedFiles.filter(item => item.id !== sf.id))}
                        className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg text-slate-400 hover:text-red-500 transition-all font-semibold"
                        title="Remove from queue"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="p-2 bg-blue-50 dark:bg-blue-950/40 text-blue-600 rounded-xl shrink-0">
                        <FileText className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 pr-6">
                        <span className="font-semibold text-xs text-slate-400 block pb-0.5">Original filename</span>
                        <span className="text-xs font-bold text-slate-700 dark:text-slate-300 truncate block max-w-xs">{sf.originalName}</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider mb-1">
                          Rename File
                        </label>
                        <input
                          type="text"
                          value={sf.name}
                          onChange={(e) => {
                            const updated = [...stagedFiles];
                            updated[index].name = e.target.value;
                            setStagedFiles(updated);
                          }}
                          className="form-input w-full py-1.5 px-3 text-xs"
                          placeholder="Filename"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider mb-1">
                          File Description / Memo
                        </label>
                        <input
                          type="text"
                          value={sf.description}
                          onChange={(e) => {
                            const updated = [...stagedFiles];
                            updated[index].description = e.target.value;
                            setStagedFiles(updated);
                          }}
                          className="form-input w-full py-1.5 px-3 text-xs"
                          placeholder="What is this document for?"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Action row */}
              <div className="flex items-center justify-end gap-3 border-t border-slate-200/60 dark:border-slate-800/80 pt-3">
                <button
                  type="button"
                  onClick={handleCancelStaging}
                  className="px-4 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold transition-all"
                >
                  Discard All
                </button>
                <button
                  type="button"
                  onClick={handleConfirmUpload} disabled={!canAddFiles}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm shadow-blue-500/20"
                >
                  <Check className="w-4 h-4" />
                  <span>Upload & Save Documents</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`hidden border-2 border-dashed rounded-3xl p-8 py-10 text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-3 ${
                isDragging 
                  ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-900/10' 
                  : 'border-slate-200 dark:border-slate-700 hover:border-blue-400 hover:bg-slate-50/50 dark:hover:bg-slate-800/20'
              }`}
            >
              <input 
                type="file" 
                ref={fileInputRef} 
                onChange={handleFileChange} 
                multiple 
                className="hidden" 
              />
              {/* Fallback: on supported mobile browsers, capture="environment"
                  opens the rear camera directly. Used only when getUserMedia
                  is unavailable; auto-uploads (no staging) via handleCameraFileChange. */}
              <input 
                type="file" 
                ref={cameraInputRef} 
                onChange={handleCameraFileChange} 
                accept="image/*" 
                capture="environment" 
                className="hidden" 
              />
              <div className="p-4 bg-blue-50/80 dark:bg-blue-950/40 text-blue-600 rounded-2xl shrink-0">
                <Upload className="w-6 h-6" />
              </div>
              <div>
                <span className="font-bold text-slate-700 dark:text-slate-300 block text-sm">
                  Drag & drop files here, or <span className="text-blue-600 dark:text-blue-400 hover:underline">browse</span>
                </span>
                <span className="text-[11px] text-slate-400 dark:text-slate-500 block mt-1">
                  Upload image, PDF, or text files up to 800KB for real-time document synchronization.
                </span>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <span className="text-[10px] text-slate-400 dark:text-slate-500">
                  Tip: use the <span className="font-bold text-emerald-600 dark:text-emerald-400">Take Photo</span> button in the header to capture receipts with your camera — they upload automatically.
                </span>
              </div>
            </div>
          )}

          {/* Uploaded File List */}
          <div className="flex-1 flex flex-col">
            <h4 className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider mb-3">
              Assets & Documents ({activeFolderFiles.length})
            </h4>

            {activeFolderFiles.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center py-10 bg-slate-50/50 dark:bg-slate-800/10 rounded-2xl border border-slate-100 dark:border-slate-800/80 text-center">
                <FileText className="w-10 h-10 text-slate-300 dark:text-slate-700 mb-2" />
                <span className="font-semibold text-slate-500 dark:text-slate-400 text-sm">No files uploaded yet</span>
                <span className="text-[11px] text-slate-400 dark:text-slate-500 mt-1 max-w-xs">
                  Upload file attachments directly into the folder to organize document entries.
                </span>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-100 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-slate-800/40">
                {activeFolderFiles.map(file => (
                  <div 
                    key={file.id} 
                    className="flex items-center justify-between p-4 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0 flex-1">
                      <div className="p-2.5 bg-blue-50 dark:bg-slate-800 rounded-xl text-blue-600 dark:text-blue-400 shrink-0">
                        {file.type.startsWith('image/') ? (
                          <File className="w-4 h-4" />
                        ) : (
                          <FileText className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0 pr-4">
                        <span className="font-bold text-sm text-slate-700 dark:text-slate-200 block truncate" title={file.name}>
                          {file.name}
                        </span>
                        {file.description && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 italic break-words block max-w-md">
                            "{file.description}"
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-slate-400 dark:text-slate-500 mt-1 font-medium">
                          <span>{formatBytes(file.size)}</span>
                          <span className="text-slate-300 dark:text-slate-700">•</span>
                          <span>{new Date(file.uploadedAt).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric'
                          })}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => setViewingFile(file)}
                        className="p-2 hover:bg-emerald-50 dark:hover:bg-emerald-950/20 rounded-xl text-emerald-600 dark:text-emerald-400 transition-colors"
                        title="View document"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleDownloadFile(file)}
                        className="p-2 hover:bg-blue-50 dark:hover:bg-blue-950/20 rounded-xl text-blue-600 dark:text-blue-400 transition-colors"
                        title="Download document"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleDeleteFile(file.id)}
                        disabled={!canDelete}
                        className="p-2 hover:bg-red-50 dark:hover:bg-red-950/25 rounded-xl text-red-500 hover:text-red-600 transition-colors disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed"
                        title={canDelete ? 'Remove document' : 'Delete Transactions permission not granted'}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      </div>
      <Modal
        open={Boolean(pendingDeleteFolder)}
        onClose={() => setPendingDeleteFolder(null)}
        title="Delete Folder"
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPendingDeleteFolder(null)}
              className="px-4 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDeleteFolder}
              className="px-4 py-2 text-xs font-bold rounded-xl bg-rose-600 hover:bg-rose-700 text-white"
            >
              Delete Folder
            </button>
          </div>
        }
      >
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {pendingDeleteFolder && pendingDeleteFolder.fileCount > 0
            ? `Delete folder "${pendingDeleteFolder.folder.name}" and its ${pendingDeleteFolder.fileCount} file(s)? This cannot be undone.`
            : pendingDeleteFolder
              ? `Delete folder "${pendingDeleteFolder.folder.name}"?`
              : ''}
        </p>
      </Modal>
      {/* Live camera capture modal — opens automatically when the header
          Take Photo button is clicked (getUserMedia). Auto-uploads on capture. */}
      {cameraOpen && (
        <div className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center p-4" onClick={closeCamera}>
          <div className="w-full max-w-2xl flex flex-col items-center gap-4" onClick={e => e.stopPropagation()}>
            <div className="w-full text-center">
              <div className="text-white font-bold text-sm">Capture Document / Receipt</div>
              <div className="text-white/50 text-[11px] mt-0.5">Point at the document, then tap capture — it uploads automatically.</div>
            </div>
            <div className="relative w-full rounded-2xl overflow-hidden bg-black border border-white/10">
              <video ref={videoRef} autoPlay playsInline muted className="w-full max-h-[65vh] object-contain bg-black" />
              {/* viewfinder corner brackets */}
              <div className="pointer-events-none absolute inset-4 border-2 border-white/30 rounded-lg" />
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={closeCamera}
                className="px-5 py-2.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-bold transition-all"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={captureAndUpload}
                disabled={cameraBusy || !canAddFiles}
                className="relative w-16 h-16 rounded-full bg-white hover:bg-emerald-400 transition-all flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed shadow-lg"
                title="Capture & upload"
              >
                <span className="w-12 h-12 rounded-full border-4 border-black/80 bg-white" />
              </button>
              <button
                type="button"
                onClick={() => { closeCamera(); cameraInputRef.current?.click(); }}
                className="px-5 py-2.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-bold transition-all"
                title="Use native camera/file picker instead"
              >
                Browse
              </button>
            </div>
          </div>
        </div>
      )}
      {viewingFile && <AttachmentViewer file={viewingFile} onClose={() => setViewingFile(null)} />}
    </div>
  );
}
