/**
 * File listing components: breadcrumbs, the folder/file list, empty state
 * and loading skeletons (T036).
 *
 * Built on Gambol: `gambol-breadcrumbs` (wrapping onto further lines
 * rather than scrolling), `gambol-list` rows with a file-type tile, a
 * tabular size and a `gambol-badge` for shared folders, `gambol-empty`,
 * `gambol-skeleton` placeholders, a `gambol-alert-danger` with Retry and
 * `gambol-load-more`. Folder names are links that open the folder; file
 * names are links that download the file. Each row's actions (file
 * Download/Share/Move/Delete, own-folder Share) sit behind one "⋯"
 * RowActionsMenu, so a row stays a single line that fits 375px without
 * horizontal scrolling (FR-007, FR-009). Only the name link acts: a tap on
 * the rest of a row does nothing (it only dismisses an open menu).
 *
 * Author: John Grimes
 */
import type { CSSProperties } from "react";
import type { FileEntry } from "../api/client";
import { formatSize } from "../lib/format";
import { Icon } from "./icons";
import type { IconName } from "./icons";
import { RowActionsMenu } from "./RowActionsMenu";
import { fileRowActions } from "./fileRowActions";

/** Props for {@link Breadcrumbs}. */
export interface BreadcrumbsProps {
  /** Relative path segments of the current folder (empty at the root). */
  segments: string[];
  /**
   * When set, the trail is a shared-space view: the first segment is the
   * mount name, Home returns to the caller's own root, and this label
   * ("Shared by <username>") is shown beside the mount crumb (R12).
   */
  sharerLabel?: string;
  /** Called with the prefix to navigate to ("" for the space root). */
  onNavigate: (prefix: string) => void;
  /** Navigate back to the caller's own space root (Home). */
  onHome: () => void;
}

/**
 * Breadcrumb trail for the current folder. The space root is always shown
 * first; every crumb except the current folder navigates up. In a shared
 * view the trail starts at the mount name (the first segment) and Home
 * leaves the mount entirely.
 *
 * @param props - segments, optional sharer label and navigation callbacks
 * @returns a breadcrumb navigation element
 */
export function Breadcrumbs({
  segments,
  sharerLabel,
  onNavigate,
  onHome,
}: BreadcrumbsProps) {
  return (
    <nav className="gambol-breadcrumbs" aria-label="Breadcrumbs">
      <ol>
        <li>
          <a
            href="#"
            onClick={(event) => {
              event.preventDefault();
              onHome();
            }}
          >
            <Icon name="house" />
            Home
          </a>
        </li>
        {segments.map((segment, index) => {
          const isLast = index === segments.length - 1;
          const isMountRoot = index === 0 && sharerLabel !== undefined;
          const target = isMountRoot
            ? ""
            : segments.slice(0, index + 1).join("/") + "/";
          return (
            <li key={`${segment}-${index}`}>
              {isLast ? (
                <span aria-current="page">{segment}</span>
              ) : (
                <a
                  href="#"
                  onClick={(event) => {
                    event.preventDefault();
                    onNavigate(target);
                  }}
                >
                  {segment}
                </a>
              )}
              {isMountRoot && (
                <span className="gambol-badge">
                  <span className="gambol-truncate">{sharerLabel}</span>
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Props for {@link EmptyState}. */
export interface EmptyStateProps {
  /** True when viewing a subfolder rather than the space root. */
  hasParent: boolean;
}

/**
 * Friendly empty state shown when a folder has no folders or files.
 *
 * @param props - whether the current folder has a parent
 * @returns the empty state element
 */
export function EmptyState({ hasParent }: EmptyStateProps) {
  return (
    <div className="gambol-empty">
      <div className="gambol-empty-icon">
        <Icon name="folder" />
      </div>
      <p className="gambol-empty-title">
        {hasParent ? "This folder is empty" : "Your space is empty"}
      </p>
      <p className="gambol-empty-text">
        Files and folders you add here will appear in this list.
      </p>
    </div>
  );
}

/**
 * Skeleton rows shown while the first page of a listing is loading,
 * shaped like the list rows they stand for.
 *
 * @returns a loading placeholder element
 */
export function LoadingSkeleton() {
  return (
    <div
      className="jivedrive-listing gambol-stack gambol-gap-sm"
      role="status"
      aria-label="Loading files"
    >
      {Array.from({ length: 5 }, (_, index) => (
        <div className="gambol-row jivedrive-skeleton-row" key={index}>
          <span className="gambol-skeleton gambol-skeleton-circle" />
          <span className="gambol-skeleton jivedrive-skeleton-name" />
          <span className="gambol-skeleton jivedrive-skeleton-size gambol-hide-narrow" />
        </div>
      ))}
    </div>
  );
}

/**
 * The leading file-type tile of a list row: a neutral tile for a file, a
 * tinted one for a folder.
 *
 * @param props - component props
 * @param props.icon - the file-type icon to draw
 * @returns the row's lead element
 */
export function RowTile({ icon }: { icon: IconName }) {
  // Folders take a category tint so they stand apart from files.
  const tint =
    icon === "file"
      ? undefined
      : ({ "--gambol-tint": "var(--color-category-2)" } as CSSProperties);
  return (
    <span className="gambol-list-lead">
      <span className="gambol-file-tile" style={tint}>
        <Icon name={icon} />
      </span>
    </span>
  );
}

/** A shared folder mounted at the recipient's space root (FR-008). */
export interface MountRow {
  /** The share id, used as `shared:<id>` in the URL. */
  id: string;
  /** Base name of the shared folder, shown as the mount row. */
  folderName: string;
  /** Username of the sharer, shown in the "Shared by" label. */
  sharerUsername: string;
}

/** Props for {@link FileListing}. */
export interface FileListingProps {
  /** Base names of subfolders in the current folder. */
  folders: string[];
  files: FileEntry[];
  /** True while the first page is loading (show skeletons). */
  loading: boolean;
  /** True while the next page is being appended. */
  loadingMore: boolean;
  /** Opaque continuation token, or null when the listing is complete. */
  nextCursor: string | null;
  /** Listing error message, or null. */
  error: string | null;
  /** True when viewing a subfolder (affects the empty state wording). */
  hasParent: boolean;
  /** Open a folder by its base name. */
  onOpenFolder: (folder: string) => void;
  /** Start a download for a file (its name link and menu item). */
  onDownload: (file: FileEntry) => void;
  /** Open the share modal for a file. */
  onShare: (file: FileEntry) => void;
  /**
   * Open the delete confirmation dialog for a file. Optional: without a
   * handler the row's menu offers no Delete.
   */
  onDelete?: (file: FileEntry) => void;
  /**
   * Open the move dialog for a file. Optional: without a handler the
   * row's menu offers no Move.
   */
  onMove?: (file: FileEntry) => void;
  /** Load the next page. */
  onLoadMore: () => void;
  /** Retry the failed initial load. */
  onRetry: () => void;
  /**
   * Open the share dialog for a folder (R13). Optional: received folder
   * rows pass no handler, so they render no actions menu (FR-015: a
   * recipient cannot re-share).
   */
  onShareFolder?: (folder: string) => void;
  /**
   * Base names of folders with outgoing shares at the space root; those
   * rows show a visible "Shared" badge (FR-018).
   */
  sharedFolders?: string[];
  /**
   * Shared folders mounted at the own-space root (FR-008). Each renders
   * as a folder row labelled "Shared by <username>"; mounts render only
   * at the own-space root and never carry an actions menu or "Shared"
   * badge.
   */
  mounts?: MountRow[];
  /** Open a mounted shared folder at its root (space + "" prefix). */
  onOpenMount?: (mountId: string) => void;
}

/**
 * The folder/file listing: folders first (clickable), then mounted shared
 * folders (at the own root), then files with human-readable sizes, plus a
 * load-more control.
 *
 * @param props - listing data and callbacks
 * @returns the listing or its placeholder states
 */
export function FileListing({
  folders,
  files,
  loading,
  loadingMore,
  nextCursor,
  error,
  hasParent,
  onOpenFolder,
  onDownload,
  onMove,
  onShare,
  onDelete,
  onLoadMore,
  onRetry,
  onShareFolder,
  sharedFolders,
  mounts,
  onOpenMount,
}: FileListingProps) {
  if (loading) return <LoadingSkeleton />;

  if (error) {
    return (
      <div className="gambol-alert gambol-alert-danger" role="alert">
        <Icon name="circle-alert" />
        <div className="gambol-alert-body">
          {error}
          <div className="gambol-alert-actions">
            <button
              className="gambol-btn gambol-btn-sm"
              type="button"
              onClick={onRetry}
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (
    folders.length === 0 &&
    files.length === 0 &&
    (mounts?.length ?? 0) === 0
  ) {
    return <EmptyState hasParent={hasParent} />;
  }

  return (
    <div>
      <ul className="gambol-list jivedrive-listing" aria-label="Files">
        {folders.map((folder) => (
          <li className="gambol-list-item" key={`folder:${folder}`}>
            <RowTile icon="folder" />
            <div className="gambol-list-body">
              <a
                className="gambol-list-title"
                href="#"
                onClick={(event) => {
                  event.preventDefault();
                  onOpenFolder(folder);
                }}
              >
                {folder}
              </a>
              {sharedFolders?.includes(folder) && (
                <div className="gambol-list-meta">
                  <span className="gambol-badge gambol-badge-solid">
                    Shared
                  </span>
                </div>
              )}
            </div>
            {onShareFolder && (
              <div className="gambol-list-actions">
                <RowActionsMenu
                  name={folder}
                  actions={[
                    {
                      label: "Share",
                      icon: <Icon name="users" />,
                      onSelect: () => onShareFolder(folder),
                    },
                  ]}
                />
              </div>
            )}
          </li>
        ))}
        {mounts?.map((mount) => (
          <li className="gambol-list-item" key={`mount:${mount.id}`}>
            <RowTile icon="folder" />
            <div className="gambol-list-body">
              <a
                className="gambol-list-title"
                href="#"
                onClick={(event) => {
                  event.preventDefault();
                  onOpenMount?.(mount.id);
                }}
              >
                {mount.folderName}
              </a>
              {/* FR-008: the label disambiguates a mount from a
                  same-named own folder; no actions menu (FR-015) and no
                  "Shared" badge on received rows. A long sharer name
                  truncates within the line. */}
              <div className="gambol-list-meta">
                <span className="gambol-badge">
                  <span className="gambol-truncate">
                    Shared by {mount.sharerUsername}
                  </span>
                </span>
              </div>
            </div>
          </li>
        ))}
        {files.map((file) => (
          <li className="gambol-list-item" key={file.key}>
            <RowTile icon="file" />
            <div className="gambol-list-body">
              <a
                className="gambol-list-title"
                href="#"
                onClick={(event) => {
                  event.preventDefault();
                  onDownload(file);
                }}
              >
                {file.name}
              </a>
            </div>
            <span className="gambol-list-trail">{formatSize(file.size)}</span>
            <div className="gambol-list-actions">
              <RowActionsMenu
                name={file.name}
                actions={fileRowActions({
                  onDownload: () => onDownload(file),
                  onShare: () => onShare(file),
                  onMove: onMove && (() => onMove(file)),
                  onDelete: onDelete && (() => onDelete(file)),
                })}
              />
            </div>
          </li>
        ))}
      </ul>
      {nextCursor && (
        <div className="gambol-load-more">
          <button
            className="gambol-btn"
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            aria-busy={loadingMore}
          >
            Load more
          </button>
        </div>
      )}
    </div>
  );
}
