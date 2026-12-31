import { useEffect, useRef, useState } from 'react';
import { ClipboardPaste, Columns2, Copy, MoreHorizontal, Rows2, Trash2 } from 'lucide-react';
import {
  collectTileNodes,
  computeSplitPixelMetrics,
  findNodeById,
  solveLayoutGeometry,
  splitRatioFromFirstPx,
} from '../../../shared/layoutTree';
import type {
  LayoutNode,
  LayoutStyle,
  PluginMeta,
  SplitDirection,
  TextHitBox,
  TileRenderStatusDto,
} from '../../../shared/types';
import { withApiBase } from '../api';

interface LayoutTreeCanvasProps {
  tree: LayoutNode;
  style: LayoutStyle;
  width: number;
  height: number;
  zoom: 'fit' | '1x' | '2x';
  previewPngUrl: string | null;
  loading: boolean;
  tileStatuses: Record<string, TileRenderStatusDto>;
  textHitBoxes: TextHitBox[];
  plugins: PluginMeta[];
  selectedNodeId: string | null;
  selectedFieldKey?: string | null;
  onSelectNode: (id: string | null) => void;
  onSelectTextField?: (tileId: string, fieldKey: string, openDialog: boolean) => void;
  onSplitTile: (tileId: string, direction: SplitDirection) => void;
  onDeleteTile: (tileId: string) => void;
  onCopyTileSettings: (tileId: string) => void;
  onPasteTileSettings: (tileId: string) => void;
  onUpdateSplitRatio: (splitId: string, ratio: number) => void;
}

export function LayoutTreeCanvas({
  tree,
  style,
  width,
  height,
  zoom,
  previewPngUrl,
  loading,
  tileStatuses,
  textHitBoxes,
  plugins,
  selectedNodeId,
  selectedFieldKey,
  onSelectNode,
  onSelectTextField,
  onSplitTile,
  onDeleteTile,
  onCopyTileSettings,
  onPasteTileSettings,
  onUpdateSplitRatio,
}: LayoutTreeCanvasProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [openMenu, setOpenMenu] = useState<{ tileId: string; top: number; left: number } | null>(null);
  const [draggingSplit, setDraggingSplit] = useState<{
    splitId: string;
    direction: SplitDirection;
    gap: number;
    boundsX: number;
    boundsY: number;
    boundsW: number;
    boundsH: number;
  } | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) return;
      if (target instanceof Element && target.closest('.tile-quick-actions')) return;
      setOpenMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    const handleClose = () => setOpenMenu(null);
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleClose, true);
    window.addEventListener('resize', handleClose);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleClose, true);
      window.removeEventListener('resize', handleClose);
    };
  }, [openMenu]);

  const openTileContextMenu = (e: React.MouseEvent<HTMLButtonElement>, tileId: string) => {
    e.stopPropagation();
    if (openMenu?.tileId === tileId) {
      setOpenMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuW = 192;
    const menuH = 216;
    const margin = 8;
    const left = Math.max(margin, Math.min(rect.right - menuW, window.innerWidth - menuW - margin));
    const openUp = rect.bottom + 4 + menuH > window.innerHeight - margin;
    const top = openUp
      ? Math.max(margin, rect.top - menuH - 4)
      : Math.max(margin, Math.min(rect.bottom + 4, window.innerHeight - menuH - margin));
    onSelectNode(tileId);
    setOpenMenu({ tileId, top, left });
  };

  const geom = solveLayoutGeometry(tree, width, height, style);
  const canDelete = tree.kind === 'split';

  const affectedTileIds = (() => {
    if (!draggingSplit) return new Set<string>();
    const splitNode = findNodeById(tree, draggingSplit.splitId);
    if (!splitNode) return new Set<string>();
    return new Set(collectTileNodes(splitNode).map((t) => t.id));
  })();

  const selectedSplitDivider =
    selectedNodeId ? geom.dividers.find((d) => d.splitId === selectedNodeId) ?? null : null;

  const getScale = (): number => {
    if (zoom === '2x') return 2;
    if (zoom === '1x') return 1;
    if (width <= 320) return 1.5;
    if (width <= 460) return 1.25;
    return 1;
  };

  const scale = getScale();
  const displayW = Math.round(width * scale);
  const displayH = Math.round(height * scale);

  const handlePointerDownDivider = (
    e: React.PointerEvent<HTMLDivElement>,
    d: (typeof geom.dividers)[number]
  ) => {
    e.stopPropagation();
    e.preventDefault();
    onSelectNode(d.splitId);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingSplit({
      splitId: d.splitId,
      direction: d.direction,
      gap: d.gap,
      boundsX: d.boundsX,
      boundsY: d.boundsY,
      boundsW: d.boundsW,
      boundsH: d.boundsH,
    });
  };

  const handlePointerMoveDivider = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSplit || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const pxX = (e.clientX - rect.left) / (rect.width / width);
    const pxY = (e.clientY - rect.top) / (rect.height / height);

    if (draggingSplit.direction === 'row') {
      const avail = Math.max(2, draggingSplit.boundsW - draggingSplit.gap);
      const targetFirstPx = Math.round(pxX - draggingSplit.boundsX - draggingSplit.gap / 2);
      onUpdateSplitRatio(draggingSplit.splitId, splitRatioFromFirstPx(targetFirstPx, avail));
    } else {
      const avail = Math.max(2, draggingSplit.boundsH - draggingSplit.gap);
      const targetFirstPx = Math.round(pxY - draggingSplit.boundsY - draggingSplit.gap / 2);
      onUpdateSplitRatio(draggingSplit.splitId, splitRatioFromFirstPx(targetFirstPx, avail));
    }
  };

  const handlePointerUpDivider = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingSplit) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setDraggingSplit(null);
    }
  };

  const describeTile = (pluginId: string | null, tileType: string | null): string => {
    if (!pluginId || !tileType) return 'Empty Tile';
    const p = plugins.find((x) => x.id === pluginId);
    const t = p?.tiles.find((x) => x.id === tileType);
    return t ? t.name : `${pluginId}/${tileType}`;
  };

  return (
    <div
      className="layout-canvas-wrap"
      onClick={() => {
        setOpenMenu(null);
        onSelectNode(null);
      }}
    >
      <div
        ref={stageRef}
        className={`layout-stage ${loading ? 'is-loading' : ''}`}
        style={{
          width: zoom === 'fit' ? '100%' : `${displayW}px`,
          maxWidth: zoom === 'fit' ? `${Math.max(480, displayW)}px` : undefined,
          aspectRatio: `${width} / ${height}`,
        }}
        onClick={(e) => {
          e.stopPropagation();
          setOpenMenu(null);
          onSelectNode(null);
        }}
      >
        {previewPngUrl ? (
          <img
            src={withApiBase(previewPngUrl)}
            alt={`Layout preview ${width}×${height}`}
            className="layout-stage-img"
            draggable={false}
          />
        ) : (
          <div className="layout-stage-blank">Rendering layout preview…</div>
        )}

        {/* Tile interactive overlay boxes */}
        <div className="layout-overlay">
          {selectedSplitDivider && (
            <div
              className="layout-split-bounds"
              style={{
                left: `${(selectedSplitDivider.boundsX / width) * 100}%`,
                top: `${(selectedSplitDivider.boundsY / height) * 100}%`,
                width: `${(selectedSplitDivider.boundsW / width) * 100}%`,
                height: `${(selectedSplitDivider.boundsH / height) * 100}%`,
              }}
              aria-hidden="true"
            />
          )}

          {geom.tiles.map((t) => {
            const isSelected = selectedNodeId === t.nodeId;
            const isResizing = affectedTileIds.has(t.nodeId);
            const isMenuOpen = openMenu?.tileId === t.nodeId;
            const status = tileStatuses[t.nodeId];
            const leftPct = (t.x / width) * 100;
            const topPct = (t.y / height) * 100;
            const widthPct = (t.width / width) * 100;
            const heightPct = (t.height / height) * 100;
            const isEmpty = !t.node.pluginId || !t.node.tileType;

            return (
              <div
                key={t.nodeId}
                role="button"
                tabIndex={0}
                aria-label={`Select tile ${describeTile(t.node.pluginId, t.node.tileType)} (${t.width}×${t.height})`}
                aria-pressed={isSelected}
                className={`layout-tile-box ${isSelected ? 'selected' : ''} ${isResizing ? 'is-resizing' : ''} ${isMenuOpen ? 'menu-open' : ''} ${isEmpty ? 'empty' : ''} ${status?.status === 'error' ? 'has-error' : ''}`}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenMenu(null);
                  onSelectNode(t.nodeId);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectNode(t.nodeId);
                  }
                }}
              >
                <span className="tile-size-pill">
                  {t.innerWidth}×{t.innerHeight}
                </span>

                {/* Hover-only floating tile menu trigger */}
                <div
                  className="tile-quick-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="tile-act-btn"
                    title="Tile actions"
                    aria-label="Tile actions"
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                    onClick={(e) => openTileContextMenu(e, t.nodeId)}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                </div>
              </div>
            );
          })}

          {/* Selectable TextBox Hitboxes for the currently selected tile */}
          {selectedNodeId &&
            onSelectTextField &&
            textHitBoxes
              .filter((hb) => hb.tileId === selectedNodeId && hb.width >= 4 && hb.height >= 4)
              .map((hb, idx) => {
                const isSelField = selectedFieldKey === hb.fieldKey;
                const isIcon = hb.kind === 'icon';
                return (
                  <button
                    key={`${hb.tileId}-${hb.fieldKey}-${idx}`}
                    type="button"
                    className={`preview-text-hitbox ${isIcon ? 'is-icon' : ''} ${isSelField ? 'selected' : ''}`}
                    title={
                      isIcon
                        ? `${hb.label} — Click to select, double-click to edit size`
                        : `${hb.label} — Click to select, double-click to edit font`
                    }
                    aria-label={isIcon ? `Select icon: ${hb.label}` : `Select text box: ${hb.label}`}
                    style={{
                      left: `${(hb.x / width) * 100}%`,
                      top: `${(hb.y / height) * 100}%`,
                      width: `${(hb.width / width) * 100}%`,
                      height: `${(hb.height / height) * 100}%`,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectTextField(hb.tileId!, hb.fieldKey, false);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onSelectTextField(hb.tileId!, hb.fieldKey, true);
                    }}
                  />
                );
              })}

          {/* Interactive Split Divider handles */}
          {geom.dividers.map((d) => {
            const isSelected = selectedNodeId === d.splitId;
            const splitNode = findNodeById(tree, d.splitId);
            const curRatio = splitNode?.kind === 'split' ? splitNode.ratio : 0.5;
            const leftPct = (d.handleX / width) * 100;
            const topPct = (d.handleY / height) * 100;
            const widthPct = (d.handleW / width) * 100;
            const heightPct = (d.handleH / height) * 100;

            return (
              <div
                key={d.splitId}
                role="slider"
                tabIndex={0}
                aria-label={`Adjust ${d.direction === 'row' ? 'horizontal' : 'vertical'} split divider`}
                aria-valuemin={10}
                aria-valuemax={90}
                aria-valuenow={Math.round(curRatio * 100)}
                className={`layout-divider-handle ${d.direction} ${isSelected ? 'selected' : ''} ${d.style === 'none' ? 'invisible-line' : ''}`}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                }}
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => handlePointerDownDivider(e, d)}
                onPointerMove={handlePointerMoveDivider}
                onPointerUp={handlePointerUpDivider}
                onPointerCancel={handlePointerUpDivider}
                onKeyDown={(e) => {
                  const metrics = computeSplitPixelMetrics(
                    d.direction === 'row' ? d.boundsW : d.boundsH,
                    d.gap,
                    curRatio
                  );
                  const deltaPx = e.shiftKey ? 10 : 1;
                  if (
                    (d.direction === 'row' && e.key === 'ArrowLeft') ||
                    (d.direction === 'column' && e.key === 'ArrowUp')
                  ) {
                    e.preventDefault();
                    onUpdateSplitRatio(d.splitId, splitRatioFromFirstPx(metrics.firstPx - deltaPx, metrics.availablePx));
                  } else if (
                    (d.direction === 'row' && e.key === 'ArrowRight') ||
                    (d.direction === 'column' && e.key === 'ArrowDown')
                  ) {
                    e.preventDefault();
                    onUpdateSplitRatio(d.splitId, splitRatioFromFirstPx(metrics.firstPx + deltaPx, metrics.availablePx));
                  }
                }}
              >
                <span className="divider-grip" />
              </div>
            );
          })}
        </div>
      </div>

      {openMenu && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Tile actions menu"
          className="tile-context-menu"
          style={{ top: openMenu.top, left: openMenu.left }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="tile-menu-item"
            onClick={() => {
              const id = openMenu.tileId;
              setOpenMenu(null);
              onSplitTile(id, 'row');
            }}
          >
            <Columns2 size={14} />
            <span>Split Left / Right</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="tile-menu-item"
            onClick={() => {
              const id = openMenu.tileId;
              setOpenMenu(null);
              onSplitTile(id, 'column');
            }}
          >
            <Rows2 size={14} />
            <span>Split Top / Bottom</span>
          </button>
          <div className="tile-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="tile-menu-item"
            onClick={() => {
              const id = openMenu.tileId;
              setOpenMenu(null);
              onCopyTileSettings(id);
            }}
          >
            <Copy size={14} />
            <span>Copy Settings</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="tile-menu-item"
            onClick={() => {
              const id = openMenu.tileId;
              setOpenMenu(null);
              onPasteTileSettings(id);
            }}
          >
            <ClipboardPaste size={14} />
            <span>Paste Settings</span>
          </button>
          <div className="tile-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="tile-menu-item danger"
            disabled={!canDelete}
            onClick={() => {
              const id = openMenu.tileId;
              setOpenMenu(null);
              onDeleteTile(id);
            }}
          >
            <Trash2 size={14} />
            <span>Delete</span>
          </button>
        </div>
      )}
    </div>
  );
}
