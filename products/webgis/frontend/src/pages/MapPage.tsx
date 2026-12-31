import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, App as AntApp, Button, Checkbox, Drawer, Empty, Input, InputNumber, Modal, Result, Segmented, Select, Slider, Space, Spin, Table, Tag, Tooltip,
} from 'antd';
import {
  AimOutlined, AppstoreOutlined, BgColorsOutlined, BorderOutlined, ClearOutlined, CloseOutlined, CloudUploadOutlined,
  ColumnWidthOutlined, CompassOutlined, CopyOutlined, DeleteOutlined, DownloadOutlined, EnvironmentOutlined, EyeOutlined, FilePdfOutlined,
  FileTextOutlined, FolderOpenOutlined, FolderOutlined, GlobalOutlined, HomeOutlined, InfoCircleOutlined, LeftOutlined, MinusOutlined, NodeIndexOutlined,
  PlusOutlined, PrinterOutlined, PushpinOutlined, RedoOutlined, ReloadOutlined, RightOutlined, SaveOutlined, SearchOutlined,
  TableOutlined, ThunderboltOutlined, UndoOutlined, ZoomInOutlined, ZoomOutOutlined,
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import OlMap from 'ol/Map';
import View from 'ol/View';
import LayerGroup from 'ol/layer/Group';
import VectorLayer from 'ol/layer/Vector';
import HeatmapLayer from 'ol/layer/Heatmap';
import TileLayer from 'ol/layer/Tile';
import VectorSource from 'ol/source/Vector';
import XYZ from 'ol/source/XYZ';
import Cluster from 'ol/source/Cluster';
import GeoJSON from 'ol/format/GeoJSON';
import Draw, { createBox } from 'ol/interaction/Draw';
import Modify from 'ol/interaction/Modify';
import Snap from 'ol/interaction/Snap';
import Translate from 'ol/interaction/Translate';
import DragZoom from 'ol/interaction/DragZoom';
import DoubleClickZoom from 'ol/interaction/DoubleClickZoom';
import Collection from 'ol/Collection';
import Feature from 'ol/Feature';
import type { FeatureLike } from 'ol/Feature';
import type { Geometry } from 'ol/geom';
import Point from 'ol/geom/Point';
import LineString from 'ol/geom/LineString';
import { fromCircle } from 'ol/geom/Polygon';
import Circle from 'ol/geom/Circle';
import { fromLonLat, toLonLat, transformExtent } from 'ol/proj';
import { getArea, getLength } from 'ol/sphere';
import { extend as extendExtent } from 'ol/extent';
import { defaults as defaultControls, OverviewMap, ScaleLine } from 'ol/control';
import { defaults as defaultInteractions } from 'ol/interaction/defaults';
import { Circle as CircleStyle, Fill, Icon, RegularShape, Stroke, Style, Text } from 'ol/style';
import { api, buildQuery, uploadApi } from '../api';
import type { AreaInfo, BasemapCatalogResponse, Catalog, EntityType, FeatureCollection, GeoFeature, GeoGeometry, LayerDef, LayerGroupDef, LayerStyle, MapProfile, MapProfileContent, Me } from '../types';
import { PERM } from '../types';
import { apiErrorMessage, formatDateTime, parseProfileContent, showApiError } from '../utils';
import { buildProfileContent, findOwnProfileByName, normalizeProfileName } from '../basemapLogic';
import { createBasemapTileLayer, type BasemapTileHandle } from '../components/basemapTiles';
import LayerAttributeTable from '../components/LayerAttributeTable';
import { onMapCommand, type MapCommand } from '../workspace/mapBus';
import AssetFileModal from '../components/workspace/AssetFileModal';
import { SEARCH_OPERATOR_LABELS, getSearchFields, operatorsForField, runAdvancedSearch, runSimpleSearch, type SearchFieldMeta, type SearchOperator } from '../searchLogic';
import { buildMapPdf, jpegBytesFromDataUrl, pdfFilename } from '../pdfExport';
import {
  DEFAULT_BASEMAP_KEY, DEFAULT_MONITORING, DEFAULT_SCALE_LOCK, PUBLIC_BASEMAP_PRESETS, THEMATIC_PALETTE, buildIncidentReportHtml, buildMobileKmz, buildThematic,
  clampZoom, combineMatchSets, constrainOrtho, coordinateRows, convertToWgs84, createZip, excelTableHtml, featureFieldValue, filterDefects, isEditableElement,
  isScaleLocked, mergePolygonDrafts, offsetLine, patternDrafts, pushViewHistory, rotateGeometry, safeFileStem, stepViewHistory, translateGeometryMeters, uniqueFieldValues,
  visibleBasemapPresets, type CoordinateSystem, type KmlLayerInput,
} from '../map/clientLogic';
import type {
  DefectDisplayMode, DraftFeature, EntryDrawMode, ExternalLayerPref, LabelConfig, LayerPref, MonitoringData, MonitoringDisplay, MonitorSelection, ScaleLock, ThematicConfig, ThematicResult, ViewHistory, ViewSnapshot,
} from '../map/clientTypes';
import { HATCH_PATTERN_KEYS, LINE_DASH_KEYS, MARKER_SHAPE_KEYS, StylePreview, hatchFillFor, styleWithDefaults, withAlpha } from '../map/symbology';

const GEO = new GeoJSON();
const DEFAULT_VIEW: ViewSnapshot = { center: [51.405, 35.705], zoom: 11.2, rotation: 0 };
const DEFAULT_MONITOR: MonitoringDisplay = { showDefects: false, defectMode: 'list', showIncidents: false, incidentMode: 'items', showVisitBases: false, showVisitPolygon: false, showGps: false, spatialDefectFilter: false };
const DRAFT_COLORS: Record<DraftFeature['changeType'], string> = { new: '#0f766e', edited: '#d97706', merged: '#7c3aed' };
const BUILTIN_LABELS: Record<string, { fa: string; en: string }> = {
  businessCode: { fa: 'کد شناسایی', en: 'Business code' }, state: { fa: 'وضعیت', en: 'State' }, areaTitle: { fa: 'امور', en: 'Area' },
  layerTitle: { fa: 'لایه', en: 'Layer' }, typeTitle: { fa: 'نوع عارضه', en: 'Asset type' }, revision: { fa: 'بازنگری', en: 'Revision' },
};
type PanelKey = 'layers' | 'basemap' | 'search' | 'style' | 'thematic' | 'profiles' | 'external' | 'coords' | 'print';
type BottomTab = 'entry' | 'monitor' | 'results' | 'table' | null;
type EntryTool = 'select' | EntryDrawMode | 'editVertex' | 'move';
type MonitorTool = 'drawVisit' | 'drawGps' | null;
type Condition = { id: string; layerId: string; fieldKey: string; operator: SearchOperator; value: string };
type DraftHistory = { past: DraftFeature[][]; present: DraftFeature[]; future: DraftFeature[][] };
type IdentifyState = { featureId: string; pixel: [number, number] } | null;
type PrintPreview = { imageUrl: string; layout: 'landscape' | 'portrait'; title: string; subtitle: string; generatedAt: string; legend: { title: string; color: string }[]; scaleText: string; attribution: string; basemapOmitted: boolean; language: string };
type LayerTreeLeaf = { kind: 'layer'; key: string; layer: LayerDef; count: number };
type LayerTreeFolder = { kind: 'group'; key: string; group: LayerGroupDef; children: LayerTreeNode[]; count: number };
type LayerTreeNode = LayerTreeLeaf | LayerTreeFolder;

function readLocal<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}
function writeLocal(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}
function newId(prefix = 'id'): string {
  return globalThis.crypto?.randomUUID?.() ?? `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}
function hexToRgba(hex: string | undefined, alpha: number, fallback = '#0f766e'): string {
  let value = /^#[0-9a-f]{6}$/i.test(hex ?? '') ? hex! : /^#[0-9a-f]{3}$/i.test(hex ?? '') ? `#${hex!.slice(1).split('').map((c) => c + c).join('')}` : fallback;
  return `rgba(${parseInt(value.slice(1, 3), 16)},${parseInt(value.slice(3, 5), 16)},${parseInt(value.slice(5, 7), 16)},${Math.max(0, Math.min(1, alpha))})`;
}
function styleColor(style: LayerStyle | undefined, fallback = '#0f766e'): string {
  return style?.fillColor || style?.color || style?.strokeColor || fallback;
}
function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob); const link = document.createElement('a');
  link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function downloadBytes(bytes: Uint8Array, filename: string, type = 'application/octet-stream'): void {
  downloadBlob(new Blob([bytes as BlobPart], { type }), filename);
}
function featureCenter3857(feature: FeatureLike): number[] | null {
  const g = feature.getGeometry(); if (!g) return null;
  if (g.getType() === 'Point') return (g as Point).getCoordinates();
  if (g.getType() === 'LineString') return (g as LineString).getCoordinateAt(0.5);
  if (g.getType() === 'Polygon' || g.getType() === 'MultiPolygon') { const p = (g as any).getInteriorPoint?.(); if (p) return p; }
  const e = g.getExtent(); return [(e[0] + e[2]) / 2, (e[1] + e[3]) / 2];
}
async function captureMapCanvas(map: OlMap): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    let settled = false; let timer: number | undefined;
    const finish = () => {
      if (settled) return; settled = true; if (timer !== undefined) window.clearTimeout(timer);
      try {
        const size = map.getSize(); if (!size || size[0] <= 0 || size[1] <= 0) throw new Error('capture_size');
        const ratio = Math.max(1, Math.min(3, map.getPixelRatio() || window.devicePixelRatio || 1));
        const output = document.createElement('canvas'); output.width = Math.round(size[0] * ratio); output.height = Math.round(size[1] * ratio);
        const ctx = output.getContext('2d'); if (!ctx) throw new Error('capture_context');
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, output.width, output.height); ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        const viewport = map.getViewport();
        const canvases = viewport ? viewport.querySelectorAll<HTMLCanvasElement>('.ol-layer canvas, canvas.ol-layer') : [];
        if (canvases.length === 0) throw new Error('capture_empty');
        canvases.forEach((canvas) => {
          if (canvas.width === 0 || canvas.height === 0) return;
          const parent = canvas.parentElement; const opacity = parent?.style.opacity || canvas.style.opacity;
          const alpha = opacity === '' || opacity == null ? 1 : Number(opacity); ctx.globalAlpha = Number.isFinite(alpha) ? alpha : 1;
          const cw = parseFloat(canvas.style.width), ch = parseFloat(canvas.style.height); let matrix: number[] = [];
          if (canvas.style.transform) { const match = /^matrix\(([^)]*)\)$/.exec(canvas.style.transform); if (match) matrix = match[1].split(',').map(Number); }
          if (matrix.length < 6 || matrix.some((n) => !Number.isFinite(n))) { const sx = Number.isFinite(cw) && cw > 0 ? cw / canvas.width : 1 / ratio; const sy = Number.isFinite(ch) && ch > 0 ? ch / canvas.height : 1 / ratio; matrix = [sx, 0, 0, sy, 0, 0]; }
          ctx.save(); ctx.transform(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5]); ctx.drawImage(canvas, 0, 0); ctx.restore();
        });
        ctx.globalAlpha = 1; ctx.setTransform(1, 0, 0, 1, 0, 0); resolve(output);
      } catch (error) { reject(error); }
    };
    map.once('rendercomplete', finish); timer = window.setTimeout(finish, 6000); map.renderSync();
  });
}
function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function printSheetHtml(p: PrintPreview): string {
  const fa = p.language !== 'en'; const dir = fa ? 'rtl' : 'ltr';
  const lab = fa ? { n: 'شمال', s: 'مقیاس', l: 'راهنما' } : { n: 'N', s: 'Scale', l: 'Legend' };
  const legend = p.legend.map((i) => `<li><i style="background:${escapeHtml(i.color)}"></i>${escapeHtml(i.title)}</li>`).join('');
  return `<!doctype html><html lang="${fa ? 'fa' : 'en'}" dir="${dir}"><head><meta charset="utf-8"><title>${escapeHtml(p.title)}</title><style>@page{size:${p.layout === 'portrait' ? 'A4 portrait' : 'A4 landscape'};margin:10mm}*{box-sizing:border-box}body{font-family:Vazirmatn,Tahoma,sans-serif;margin:0;color:#142622;background:#fff}.sheet{padding:6mm;display:flex;flex-direction:column;gap:6mm;min-height:180mm}.head{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #0f766e;padding-bottom:8px}h1{margin:0;font-size:22px}p{margin:3px 0 0;color:#526561;font-size:12px}.meta{font-size:11px;color:#64748b}.map{width:100%;object-fit:contain;max-height:125mm;border-radius:6px;border:1px solid #d7e2df}.bottom{display:flex;justify-content:space-between;gap:20px;font-size:11px}.legend{list-style:none;padding:0;margin:0;display:flex;flex-wrap:wrap;gap:5px 12px}.legend li{display:flex;align-items:center;gap:6px}.legend i{display:inline-block;width:12px;height:12px;border-radius:3px}.north{display:inline-flex;flex-direction:column;align-items:center;font-weight:800;color:#0f766e;font-size:12px}.north:before{content:'▲';font-size:22px;line-height:1}</style></head><body><div class="sheet"><div class="head"><div><h1>${escapeHtml(p.title)}</h1>${p.subtitle ? `<p>${escapeHtml(p.subtitle)}</p>` : ''}</div><div class="meta">${escapeHtml(p.generatedAt)}<br>${escapeHtml(p.attribution)}</div></div><img class="map" src="${p.imageUrl}" alt=""><div class="bottom"><div><strong>${lab.l}</strong>${legend ? `<ul class="legend">${legend}</ul>` : ' —'}</div><div style="display:flex;gap:18px;align-items:flex-end"><div class="north">${lab.n}</div><div><strong>${lab.s}</strong><br>${escapeHtml(p.scaleText)}</div></div></div></div></body></html>`;
}

export default function MapPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language === 'en' ? 'en' : 'fa';
  const { message, modal } = AntApp.useApp();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const savedInitialView = useMemo<ViewSnapshot | null>(() => {
    const raw = readLocal<unknown>('webgis.lastView', null);
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Partial<ViewSnapshot>;
    if (!Array.isArray(value.center) || value.center.length !== 2 || !value.center.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    if (typeof value.zoom !== 'number' || !Number.isFinite(value.zoom)) return null;
    return { center: [value.center[0], value.center[1]], zoom: clampZoom(value.zoom), rotation: typeof value.rotation === 'number' && Number.isFinite(value.rotation) ? value.rotation : 0 };
  }, []);
  const [panel, setPanel] = useState<PanelKey | null>(null);
  const [bottomTab, setBottomTab] = useState<BottomTab>(null);
  const [tableLayerId, setTableLayerId] = useState<string | null>(null);
  const [basemapKey, setBasemapKey] = useState<string>(() => { try { return localStorage.getItem('webgis.lastBasemapKey') || DEFAULT_BASEMAP_KEY; } catch { return DEFAULT_BASEMAP_KEY; } });
  const [basemapError, setBasemapError] = useState(false);
  const [hiddenBasemapKeys, setHiddenBasemapKeys] = useState<string[]>(() => readLocal('webgis.hiddenBasemaps', []));
  const [layerPrefs, setLayerPrefs] = useState<Record<string, LayerPref>>(() => readLocal('webgis.layerPrefs', {}));
  const [areaLayerVisibility, setAreaLayerVisibility] = useState<Record<string, boolean>>(() => readLocal('webgis.areaLayerVisibility', {}));
  const [collapsedAreaIds, setCollapsedAreaIds] = useState<Record<string, boolean>>({});
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Record<string, boolean>>({});
  const [expandedLayerKeys, setExpandedLayerKeys] = useState<Record<string, boolean>>({});
  const [externalPrefs, setExternalPrefs] = useState<ExternalLayerPref[]>(() => readLocal('webgis.externalPrefs', []));
  const [removedExternalIds, setRemovedExternalIds] = useState<string[]>(() => readLocal('webgis.removedExternalIds', []));
  const [uploadingExternal, setUploadingExternal] = useState(false);
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const [identify, setIdentify] = useState<IdentifyState>(null);
  const [identifyMode, setIdentifyMode] = useState(false);
  const [assetFileOpen, setAssetFileOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [liveCoords, setLiveCoords] = useState<[number, number] | null>(null);
  const [viewCenter, setViewCenter] = useState<[number, number]>(savedInitialView?.center ?? DEFAULT_VIEW.center);
  const [currentZoom, setCurrentZoom] = useState(savedInitialView?.zoom ?? DEFAULT_VIEW.zoom);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [rectZoomActive, setRectZoomActive] = useState(false);
  const [measureMode, setMeasureMode] = useState<'location' | 'distance' | 'area' | null>(null);
  const [measureText, setMeasureText] = useState<string | null>(null);
  const [targetLayerId, setTargetLayerId] = useState<string | null>(null);
  const [searchMode, setSearchMode] = useState<'filter' | 'query'>('filter');
  const [conditions, setConditions] = useState<Condition[]>([{ id: 'c1', layerId: '', fieldKey: 'businessCode', operator: 'contains', value: '' }]);
  const [combinator, setCombinator] = useState<'AND' | 'OR'>('AND');
  const [queryText, setQueryText] = useState('');
  const [queryLayerId, setQueryLayerId] = useState<string | null>(null);
  const [searchResultIds, setSearchResultIds] = useState<string[] | null>(null);
  const [searchDisplay, setSearchDisplay] = useState<'items' | 'clusters'>('items');
  const [searchSummary, setSearchSummary] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [styleLayerId, setStyleLayerId] = useState<string | null>(null);
  const [savingLayerStyle, setSavingLayerStyle] = useState(false);
  const [thematicState, setThematicState] = useState<{ enabled: boolean; layerId: string | null; field1: string; field2: string | null }>({ enabled: false, layerId: null, field1: '', field2: null });
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [saveProfileOpen, setSaveProfileOpen] = useState(false);
  const [saveProfileName, setSaveProfileName] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [convertFrom, setConvertFrom] = useState<CoordinateSystem>('wgs84');
  const [convertTo, setConvertTo] = useState<CoordinateSystem>('utm39n');
  const [convertX, setConvertX] = useState('51.389');
  const [convertY, setConvertY] = useState('35.6892');
  const [printOptions, setPrintOptions] = useState({ layout: 'landscape' as 'landscape' | 'portrait', title: '', subtitle: '', includeLegend: true, includeBasemap: true });
  const [printBusy, setPrintBusy] = useState(false);
  const [printPreview, setPrintPreview] = useState<PrintPreview | null>(null);
  const [printPreviewOpen, setPrintPreviewOpen] = useState(false);
  const [draftHistory, setDraftHistory] = useState<DraftHistory>(() => {
    const saved = readLocal<unknown>('webgis.entry.drafts', []);
    return { past: [], present: Array.isArray(saved) ? saved.filter((d): d is DraftFeature => !!d && typeof d === 'object' && typeof (d as DraftFeature).id === 'string' && !!(d as DraftFeature).geometry) : [], future: [] };
  });
  const drafts = draftHistory.present;
  const [selectedDraftIds, setSelectedDraftIds] = useState<string[]>([]);
  const [postingDrafts, setPostingDrafts] = useState(false);
  const [entryTool, setEntryTool] = useState<EntryTool>('select');
  const [orthoMode, setOrthoMode] = useState<'free' | 'horizontal' | 'vertical'>('free');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [angleInput, setAngleInput] = useState(0);
  const [offsetMeters, setOffsetMeters] = useState(50);
  const [moveDx, setMoveDx] = useState(50);
  const [moveDy, setMoveDy] = useState(0);
  const [patternRows, setPatternRows] = useState(2);
  const [patternCols, setPatternCols] = useState(3);
  const [patternDx, setPatternDx] = useState(200);
  const [patternDy, setPatternDy] = useState(200);
  const [scaleLock, setScaleLock] = useState<ScaleLock>(() => ({ ...DEFAULT_SCALE_LOCK, ...readLocal('webgis.entry.scaleLock', {}) }));
  const [monitoring, setMonitoring] = useState<MonitoringData>(() => {
    const saved = readLocal<Partial<MonitoringData>>('webgis.monitoring', {});
    return {
      defects: Array.isArray(saved.defects) ? saved.defects : DEFAULT_MONITORING.defects,
      visitBases: Array.isArray(saved.visitBases) ? saved.visitBases : DEFAULT_MONITORING.visitBases,
      incidents: Array.isArray(saved.incidents) ? saved.incidents : DEFAULT_MONITORING.incidents,
      gpsRoute: Array.isArray(saved.gpsRoute) ? saved.gpsRoute : DEFAULT_MONITORING.gpsRoute.map((p) => [...p] as [number, number]),
      visitPolygon: saved.visitPolygon ?? null,
    };
  });
  const [monitorDisplay, setMonitorDisplay] = useState<MonitoringDisplay>(() => ({ ...DEFAULT_MONITOR, ...readLocal('webgis.monitor.display', {}) }));
  const [monitorPopup, setMonitorPopup] = useState<MonitorSelection>(null);
  const [monitorTool, setMonitorTool] = useState<MonitorTool>(null);
  const [gpsTracking, setGpsTracking] = useState(false);

  const meQuery = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/v1/me') });
  const canProfiles = !!meQuery.data?.permissions?.[PERM.MAP_PROFILES];
  const canPrint = !!meQuery.data?.permissions?.[PERM.MAP_PRINT];
  const canImport = !!meQuery.data?.permissions?.[PERM.FIELD_IMPORT];
  const catalogQuery = useQuery({ queryKey: ['catalog'], queryFn: () => api<Catalog>('/api/v1/catalog') });
  const featuresQuery = useQuery({ queryKey: ['features', 'default'], queryFn: () => api<FeatureCollection>(`/api/v1/features${buildQuery({ bbox: '-180,-90,180,90' })}`) });
  const basemapsQuery = useQuery({ queryKey: ['basemaps'], queryFn: () => api<BasemapCatalogResponse>('/api/webgis/v1/basemaps') });
  const areasQuery = useQuery({ queryKey: ['areas'], queryFn: () => api<{ items: AreaInfo[] }>('/api/v1/areas') });
  const profilesQuery = useQuery({ queryKey: ['profiles'], queryFn: () => api<{ items: MapProfile[] }>('/api/v1/profiles'), enabled: canProfiles });
  const catalog = catalogQuery.data;
  const features = featuresQuery.data?.features ?? [];
  const layers = useMemo(() => [...(catalog?.layers ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)), [catalog]);
  const layerById = useMemo(() => new Map(layers.map((layer) => [layer.id, layer])), [layers]);
  const typeById = useMemo(() => new Map((catalog?.entityTypes ?? []).map((type) => [type.id, type])), [catalog]);
  const layerGroupById = useMemo(() => new Map((catalog?.layerGroups ?? []).map((group) => [group.id, group])), [catalog]);
  const orgBasemaps = useMemo(() => [...(basemapsQuery.data?.items ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)), [basemapsQuery.data]);
  const areas = useMemo(() => [...(areasQuery.data?.items ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)), [areasQuery.data]);
  const areaById = useMemo(() => new Map(areas.map((area) => [area.id, area])), [areas]);
  const profiles = profilesQuery.data?.items ?? [];
  const ownProfiles = profiles.filter((p) => p.isOwner && !p.isSystem);
  const systemProfile = profiles.find((p) => p.isSystem) ?? null;
  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? null;
  const externalIds = useMemo(() => new Set([...externalPrefs.map((p) => p.layerId), ...removedExternalIds]), [externalPrefs, removedExternalIds]);
  const orgLayers = useMemo(() => layers.filter((layer) => !externalIds.has(layer.id)), [layers, externalIds]);
  const externalLayers = useMemo(() => externalPrefs.map((pref) => ({ pref, layer: layerById.get(pref.layerId) })).filter((item): item is { pref: ExternalLayerPref; layer: LayerDef } => !!item.layer), [externalPrefs, layerById]);
  const searchableLayers = orgLayers;
  const selectedFeature = features.find((f) => f.id === selectedFeatureId) ?? null;
  const scaleLockedNow = isScaleLocked(scaleLock, currentZoom);
  const thematicResult: ThematicResult = useMemo(() => {
    if (!thematicState.enabled || !thematicState.field1) return { legend: [], colors: {} };
    return buildThematic(features, thematicState.layerId, { field1: thematicState.field1, field2: thematicState.field2, palette: THEMATIC_PALETTE });
  }, [features, thematicState]);
  const searchCtx = useMemo(() => ({ layerById, typeById }), [layerById, typeById]);
  const visibleBasemaps = useMemo(() => visibleBasemapPresets(hiddenBasemapKeys, []), [hiddenBasemapKeys]);
  const selectedBasemap = useMemo(() => {
    if (basemapKey.startsWith('public:')) return PUBLIC_BASEMAP_PRESETS.find((b) => b.key === basemapKey) ?? null;
    if (basemapKey.startsWith('org:')) {
      const item = orgBasemaps.find((b) => b.id === basemapKey.slice(4));
      return item ? { key: basemapKey, titleFa: item.title, titleEn: item.title, group: 'org' as const, attribution: item.attribution, maxZoom: 21, online: true, id: item.id, item } : null;
    }
    return null;
  }, [basemapKey, orgBasemaps]);
  const visibleDefects = useMemo(() => filterDefects(monitoring, monitorDisplay.spatialDefectFilter), [monitoring, monitorDisplay.spatialDefectFilter]);

  const styleRef = useRef<any>({});
  styleRef.current = { layerById, typeById, layerPrefs, areaById, areaLayerVisibility, thematicEnabled: thematicState.enabled, thematicColors: thematicResult.colors, externalIds, externalPrefs, selectedFeatureId, searchResultIds, searchMode, language, selectedDraftIds };
  const clickRef = useRef<any>({});
  clickRef.current = { entryTool, bottomTab, searchMode, searchResultIds, externalIds, monitorDisplay, language, identifyMode };
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const monitorToolRef = useRef<MonitorTool>(null); monitorToolRef.current = monitorTool;
  const historyRef = useRef<ViewHistory>({ items: [savedInitialView ?? DEFAULT_VIEW], index: 0 });
  const [history, setHistoryState] = useState<ViewHistory>(historyRef.current);
  const setHistory = (next: ViewHistory) => { historyRef.current = next; setHistoryState(next); };
  const setMonitorDisplayPersisted = (updater: (prev: MonitoringDisplay) => MonitoringDisplay) => {
    setMonitorDisplay((prev) => { const next = updater(prev); writeLocal('webgis.monitor.display', next); return next; });
  };

  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<OlMap | null>(null);
  const basemapGroupRef = useRef<LayerGroup | null>(null);
  const basemapHandleRef = useRef<BasemapTileHandle | null>(null);
  const basemapGenerationRef = useRef(0);
  const mainSourceRef = useRef<VectorSource | null>(null);
  const mainLayerRef = useRef<VectorLayer<VectorSource> | null>(null);
  const tempSourceRef = useRef<VectorSource | null>(null);
  const draftSourceRef = useRef<VectorSource | null>(null);
  const draftLayerRef = useRef<VectorLayer<VectorSource> | null>(null);
  const searchSourceRef = useRef<VectorSource | null>(null);
  const searchLayerRef = useRef<VectorLayer<VectorSource> | null>(null);
  const searchClusterLayerRef = useRef<VectorLayer<Cluster> | null>(null);
  const defectSourceRef = useRef<VectorSource | null>(null);
  const defectLayerRef = useRef<VectorLayer<VectorSource> | null>(null);
  const defectClusterLayerRef = useRef<VectorLayer<Cluster> | null>(null);
  const defectHeatLayerRef = useRef<HeatmapLayer | null>(null);
  const incidentSourceRef = useRef<VectorSource | null>(null);
  const incidentLayerRef = useRef<VectorLayer<VectorSource> | null>(null);
  const incidentClusterLayerRef = useRef<VectorLayer<Cluster> | null>(null);
  const visitBaseSourceRef = useRef<VectorSource | null>(null);
  const visitBaseLayerRef = useRef<VectorLayer<VectorSource> | null>(null);
  const visitPolygonSourceRef = useRef<VectorSource | null>(null);
  const visitPolygonLayerRef = useRef<VectorLayer<VectorSource> | null>(null);
  const gpsSourceRef = useRef<VectorSource | null>(null);
  const gpsLayerRef = useRef<VectorLayer<VectorSource> | null>(null);
  const featureMapRef = useRef<Map<string, Feature<Geometry>>>(new Map());
  const draftFeatureMapRef = useRef<Map<string, Feature<Geometry>>>(new Map());
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const dblClickRef = useRef<DoubleClickZoom | null>(null);
  const overviewControlRef = useRef<OverviewMap | null>(null);
  const gpsWatchRef = useRef<number | null>(null);
  const appliedProfileRef = useRef<string | null>(null);
  const initialFitDoneRef = useRef(!!savedInitialView);
  const lastPointerUpdateRef = useRef(0);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const commitDrafts = (next: DraftFeature[] | ((current: DraftFeature[]) => DraftFeature[])) => {
    setDraftHistory((h) => ({ past: [...h.past.slice(-59), h.present], present: typeof next === 'function' ? next(h.present) : next, future: [] }));
  };
  const undoDrafts = () => setDraftHistory((h) => h.past.length === 0 ? h : { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] });
  const redoDrafts = () => setDraftHistory((h) => h.future.length === 0 ? h : { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) });

  function markerImage(shape: string | undefined, color: string, radius: number, strokeColor = '#ffffff', strokeWidth?: number) {
    const fill = new Fill({ color }); const stroke = new Stroke({ color: strokeColor, width: strokeWidth ?? Math.max(1.2, radius * 0.17) });
    switch (shape) {
      case 'triangle': return new RegularShape({ points: 3, radius: radius * 1.15, radius2: 0, fill, stroke });
      case 'square': return new RegularShape({ points: 4, radius, radius2: radius, angle: Math.PI / 4, fill, stroke });
      case 'diamond': return new RegularShape({ points: 4, radius: radius * 1.15, radius2: 0, fill, stroke });
      case 'star': return new RegularShape({ points: 5, radius: radius * 1.25, radius2: radius * 0.52, fill, stroke });
      case 'cross': return new RegularShape({ points: 4, radius, radius2: radius * 0.32, angle: Math.PI / 4, fill, stroke });
      default: return new CircleStyle({ radius, fill, stroke });
    }
  }
  function markerStyle(shape: string | undefined, color: string, radius: number, rotation = 0, strokeColor = '#ffffff', strokeWidth?: number) {
    if ((!shape || shape === 'circle') && rotation === 0) return markerImage('circle', color, radius, strokeColor, strokeWidth);
    if ((!shape || shape === 'circle') && rotation !== 0) return new RegularShape({ points: 3, radius: radius * 1.2, radius2: radius * 0.35, rotation, fill: new Fill({ color }), stroke: new Stroke({ color: strokeColor, width: strokeWidth ?? 1.5 }) });
    const base = markerImage(shape, color, radius, strokeColor, strokeWidth) as RegularShape; if (rotation !== 0) base.setRotation(rotation); return base;
  }
  function mainStyle(feature: FeatureLike, resolution: number): Style[] | undefined {
    const s = styleRef.current; const layerId = feature.get('layerId') as string; const layer = s.layerById.get(layerId) as LayerDef | undefined;
    if (!layer) return undefined;
    if (s.externalIds.has(layerId)) { const ext = s.externalPrefs.find((p: ExternalLayerPref) => p.layerId === layerId); if (!ext) return undefined; }
    if (s.searchMode === 'filter' && s.searchResultIds && !s.searchResultIds.includes(String(feature.getId()))) return undefined;
    const pref: LayerPref = s.layerPrefs[layerId] ?? {}; if (pref.visible === false) return undefined;
    const featureArea = feature.get('areaId') ? s.areaById.get(String(feature.get('areaId'))) : undefined;
    if (featureArea && s.areaLayerVisibility[`${featureArea.code}:${layer.code}`] === false) return undefined;
    const opacity = pref.opacity ?? 1;
    const rich = styleWithDefaults({ ...(layer.style ?? {}), ...(pref.style ?? {}) });
    const extColor = s.externalPrefs.find((p: ExternalLayerPref) => p.layerId === layerId)?.color as string | undefined;
    const overrideColor = (s.thematicEnabled ? s.thematicColors[String(feature.getId())] : undefined) ?? extColor;
    if (overrideColor) { rich.fillColor = overrideColor; rich.strokeColor = overrideColor; rich.color = overrideColor; }
    const zoom = mapRef.current?.getView().getZoomForResolution(resolution) ?? 12; const type = feature.getGeometry()?.getType(); const styles: Style[] = [];
    const selected = s.selectedFeatureId === String(feature.getId());
    if (type === 'Point' || type === 'MultiPoint') {
      const radius = Math.max(3, rich.radius);
      const image = rich.markerImage && /^data:image\/png;base64,/i.test(rich.markerImage)
        ? new Icon({ src: rich.markerImage, anchor: [0.5, 0.5], width: Math.round(Math.min(120, Math.max(16, radius * 3.2))), opacity })
        : markerStyle(rich.markerShape, withAlpha(rich.fillColor, Math.max(0.85, rich.fillOpacity) * opacity, '#0f766e'), selected ? radius + 2 : radius, 0, withAlpha(rich.strokeColor, 0.95 * opacity, '#0b5c68'), Math.max(1, rich.strokeWidth) * opacity);
      styles.push(new Style({ image }));
    } else if (type === 'LineString' || type === 'MultiLineString') {
      const width = Math.max(0.5, rich.strokeWidth);
      const dash = rich.lineDash === 'dashed' ? [8, 6] : rich.lineDash === 'dotted' ? [2, 6] : undefined;
      if (selected) styles.push(new Style({ stroke: new Stroke({ color: 'rgba(255,255,255,.95)', width: width + 5, lineCap: 'round' }) }));
      styles.push(new Style({ stroke: new Stroke({ color: withAlpha(rich.strokeColor, 0.95 * opacity, '#0b5c68'), width: selected ? width + 2 : width, lineDash: dash, lineCap: 'round', lineJoin: 'round' }) }));
    } else if (type === 'Polygon' || type === 'MultiPolygon') {
      const width = Math.max(0.5, rich.strokeWidth);
      if (selected) styles.push(new Style({ stroke: new Stroke({ color: 'rgba(255,255,255,.95)', width: width + 5 }), fill: new Fill({ color: 'rgba(255,255,255,.06)' }) }));
      styles.push(new Style({ fill: hatchFillFor(rich, opacity), stroke: new Stroke({ color: withAlpha(rich.strokeColor, 0.95 * opacity, '#0b5c68'), width: selected ? width + 2 : width, lineDash: rich.lineDash === 'dashed' ? [8, 6] : rich.lineDash === 'dotted' ? [2, 6] : undefined, lineJoin: 'round', lineCap: 'round' }) }));
    }
    const label = pref.label;
    if (label?.field && zoom >= label.minZoom && zoom <= label.maxZoom) {
      const raw = featureFieldValue({ id: String(feature.getId()), properties: { ...(feature.getProperties() as any) }, geometry: null, type: 'Feature' }, label.field);
      if (raw !== null && raw !== undefined && raw !== '') {
        const schema = s.typeById.get(feature.get('typeId') as string)?.schema?.fields?.find((f: any) => f.key === label.field);
        const text = schema?.enumValues ? schema.enumValues.find((v: any) => v.code === raw)?.title ?? String(raw) : typeof raw === 'boolean' ? (raw ? t('common.yes') : t('common.no')) : String(raw);
        styles.push(new Style({ text: new Text({ text, font: `600 ${Math.max(8, label.fontSize)}px Vazirmatn, Tahoma, sans-serif`, fill: new Fill({ color: label.color || '#142622' }), stroke: new Stroke({ color: 'rgba(255,255,255,.92)', width: 3 }), offsetY: type === 'Point' || type === 'MultiPoint' ? -(Math.max(3, rich.radius) + 9) : -10, overflow: true, placement: 'point' }) }));
      }
    }
    return styles.length > 0 ? styles : undefined;
  }
  function draftStyle(feature: FeatureLike, resolution: number): Style[] | undefined {
    const s = styleRef.current; const changeType = (feature.get('changeType') as DraftFeature['changeType']) ?? 'new';
    const color = (feature.get('color') as string) || DRAFT_COLORS[changeType]; const selected = s.selectedDraftIds.includes(String(feature.getId()));
    const angle = (Number(feature.get('symbolAngle') ?? 0) * Math.PI) / 180; const type = feature.getGeometry()?.getType(); const styles: Style[] = [];
    if (selected) {
      if (type === 'Point') styles.push(new Style({ image: new CircleStyle({ radius: 15, fill: new Fill({ color: 'rgba(59,130,246,.18)' }), stroke: new Stroke({ color: '#3b82f6', width: 2 }) })}));
      else if (type === 'LineString' || type === 'MultiLineString') styles.push(new Style({ stroke: new Stroke({ color: 'rgba(59,130,246,.35)', width: 9 })}));
      else styles.push(new Style({ stroke: new Stroke({ color: 'rgba(59,130,246,.45)', width: 6 }), fill: new Fill({ color: 'rgba(59,130,246,.08)' })}));
    }
    if (type === 'Point') styles.push(new Style({ image: markerStyle(angle === 0 ? 'circle' : 'triangle', color, selected ? 9 : 8, angle)}));
    else if (type === 'LineString' || type === 'MultiLineString') styles.push(new Style({ stroke: new Stroke({ color, width: selected ? 4.5 : 3.5, lineDash: changeType === 'new' ? undefined : [9, 5] })}));
    else styles.push(new Style({ fill: new Fill({ color: hexToRgba(color, 0.3) }), stroke: new Stroke({ color, width: selected ? 4 : 3, lineDash: changeType === 'merged' ? [10, 5] : undefined })}));
    const name = feature.get('name') as string | undefined; const zoom = mapRef.current?.getView().getZoomForResolution(resolution) ?? 12;
    if (name && zoom >= 12) styles.push(new Style({ text: new Text({ text: name, font: '600 11px Vazirmatn, sans-serif', fill: new Fill({ color: DRAFT_COLORS[changeType] }), stroke: new Stroke({ color: 'rgba(255,255,255,.94)', width: 3 }), offsetY: -17}) }));
    return styles;
  }

  // Map initialization (once).
  useEffect(() => {
    const el = mapElRef.current; if (!el) return;
    const initial = historyRef.current.items[0];
    const view = new View({ center: fromLonLat(initial.center), zoom: initial.zoom, rotation: initial.rotation, minZoom: 2, maxZoom: 22 });
    const basemapGroup = new LayerGroup({ layers: [], zIndex: 0 });
    const mainSource = new VectorSource();
    const mainLayer = new VectorLayer({ source: mainSource, zIndex: 10, style: (feature, resolution) => mainStyleRef.current(feature, resolution) });
    const draftSource = new VectorSource();
    const draftLayer = new VectorLayer({ source: draftSource, zIndex: 18, style: (feature, resolution) => draftStyleRef.current(feature, resolution) });
    const tempSource = new VectorSource();
    const tempLayer = new VectorLayer({ source: tempSource, zIndex: 22, style: new Style({ stroke: new Stroke({ color: '#d97706', width: 2.5, lineDash: [7, 5] }), fill: new Fill({ color: 'rgba(217,119,6,.12)' }), image: new CircleStyle({ radius: 6, fill: new Fill({ color: '#d97706' }), stroke: new Stroke({ color: '#fff', width: 2 }) }) }) });
    const searchSource = new VectorSource();
    const searchClusterSource = new Cluster({ distance: 48, source: searchSource });
    const searchLayer = new VectorLayer({ source: searchSource, zIndex: 32, style: new Style({ image: new RegularShape({ points: 3, radius: 12, radius2: 0, rotation: Math.PI, fill: new Fill({ color: '#e11d48' }), stroke: new Stroke({ color: '#fff', width: 2 }), displacement: [0, -7] }) }) });
    const searchClusterLayer = new VectorLayer({ source: searchClusterSource, zIndex: 31, style: (feature) => { const size = (feature.get('features') as Feature[] | undefined)?.length ?? 1; return new Style({ image: new CircleStyle({ radius: 15 + Math.min(10, Math.sqrt(size) * 2), fill: new Fill({ color: 'rgba(225,29,72,.86)' }), stroke: new Stroke({ color: '#fff', width: 2 }) }), text: new Text({ text: String(size), fill: new Fill({ color: '#fff' }), font: '700 12px Vazirmatn, sans-serif' }) }); } });
    const defectSource = new VectorSource();
    const defectClusterSource = new Cluster({ distance: 46, source: defectSource });
    const defectLayer = new VectorLayer({ source: defectSource, zIndex: 42, style: (feature) => { const sev = feature.get('severity'); const color = sev === 'critical' ? '#dc2626' : sev === 'major' ? '#d97706' : '#2563eb'; return new Style({ image: new CircleStyle({ radius: sev === 'critical' ? 9 : 7, fill: new Fill({ color }), stroke: new Stroke({ color: '#fff', width: 2 }) }), text: new Text({ text: String(feature.get('label') ?? ''), offsetY: -16, font: '700 10px Vazirmatn, sans-serif', fill: new Fill({ color: '#172321' }), stroke: new Stroke({ color: 'rgba(255,255,255,.92)', width: 3 }) }) }); } });
    const defectClusterLayer = new VectorLayer({ source: defectClusterSource, zIndex: 43, style: (feature) => { const children = feature.get('features') as Feature[] | undefined; const size = children?.length ?? 1; const critical = children?.some((f) => f.get('severity') === 'critical'); return new Style({ image: new CircleStyle({ radius: 15 + Math.min(12, Math.sqrt(size) * 2.5), fill: new Fill({ color: critical ? 'rgba(220,38,38,.88)' : 'rgba(217,119,6,.88)' }), stroke: new Stroke({ color: '#fff', width: 2 }) }), text: new Text({ text: String(size), fill: new Fill({ color: '#fff' }), font: '700 12px Vazirmatn, sans-serif' }) }); } });
    const defectHeatLayer = new HeatmapLayer({ source: defectSource, zIndex: 41, radius: 26, blur: 20, weight: (feature) => Number(feature.get('weight') ?? 0.5), gradient: ['#eff6ff', '#93c5fd', '#fde047', '#fb923c', '#dc2626'] }); defectHeatLayer.setVisible(false);
    const incidentSource = new VectorSource(); const incidentClusterSource = new Cluster({ distance: 44, source: incidentSource });
    const incidentLayer = new VectorLayer({ source: incidentSource, zIndex: 45, style: (feature) => new Style({ image: new RegularShape({ points: 4, radius: 10, radius2: 0, rotation: Math.PI / 4, fill: new Fill({ color: '#b91c1c' }), stroke: new Stroke({ color: '#fff', width: 2 }) }), text: new Text({ text: String(feature.get('label') ?? ''), offsetY: -18, font: '700 10px Vazirmatn, sans-serif', fill: new Fill({ color: '#7f1d1d' }), stroke: new Stroke({ color: 'rgba(255,255,255,.92)', width: 3 }) }) }) });
    const incidentClusterLayer = new VectorLayer({ source: incidentClusterSource, zIndex: 46, style: (feature) => { const size = (feature.get('features') as Feature[] | undefined)?.length ?? 1; return new Style({ image: new RegularShape({ points: 4, radius: 15 + Math.min(10, Math.sqrt(size) * 2), radius2: 0, rotation: Math.PI / 4, fill: new Fill({ color: 'rgba(185,28,28,.88)' }), stroke: new Stroke({ color: '#fff', width: 2 }) }), text: new Text({ text: String(size), fill: new Fill({ color: '#fff' }), font: '700 12px Vazirmatn, sans-serif' }) }); } });
    const visitBaseSource = new VectorSource();
    const visitBaseLayer = new VectorLayer({ source: visitBaseSource, zIndex: 50, style: (feature) => new Style({ image: new RegularShape({ points: 4, radius: 11, radius2: 11, fill: new Fill({ color: '#0f766e' }), stroke: new Stroke({ color: '#fff', width: 2 }) }), text: new Text({ text: String(feature.get('label') ?? ''), offsetY: -20, font: '700 11px Vazirmatn, sans-serif', fill: new Fill({ color: '#0f3d38' }), stroke: new Stroke({ color: 'rgba(255,255,255,.95)', width: 3 }) }) }) });
    const visitPolygonSource = new VectorSource(); const visitPolygonLayer = new VectorLayer({ source: visitPolygonSource, zIndex: 8, style: new Style({ fill: new Fill({ color: 'rgba(15,118,110,.08)' }), stroke: new Stroke({ color: '#0f766e', width: 2, lineDash: [8, 6] }) }) });
    const gpsSource = new VectorSource(); const gpsLayer = new VectorLayer({ source: gpsSource, zIndex: 55, style: new Style({ stroke: new Stroke({ color: '#2563eb', width: 3 }), image: new CircleStyle({ radius: 5, fill: new Fill({ color: '#2563eb' }), stroke: new Stroke({ color: '#fff', width: 1.5 }) }) }) });
    const map = new OlMap({
      target: el,
      layers: [basemapGroup, visitPolygonLayer, mainLayer, draftLayer, tempLayer, searchLayer, searchClusterLayer, defectHeatLayer, defectLayer, defectClusterLayer, incidentLayer, incidentClusterLayer, visitBaseLayer, gpsLayer],
      view,
      controls: defaultControls({ attribution: false, zoom: false, rotate: false }).extend([new ScaleLine({ units: 'metric', bar: false, minWidth: 90, text: true })]),
      interactions: defaultInteractions({ altShiftDragRotate: false, pinchRotate: false }),
    });
    dblClickRef.current = (map.getInteractions().getArray().find((i) => i instanceof DoubleClickZoom) as DoubleClickZoom | undefined) ?? null;
    Object.assign(mapRef, { current: map }); Object.assign(basemapGroupRef, { current: basemapGroup }); Object.assign(mainSourceRef, { current: mainSource }); Object.assign(mainLayerRef, { current: mainLayer });
    Object.assign(tempSourceRef, { current: tempSource }); Object.assign(draftSourceRef, { current: draftSource }); Object.assign(draftLayerRef, { current: draftLayer });
    Object.assign(searchSourceRef, { current: searchSource }); Object.assign(searchLayerRef, { current: searchLayer }); Object.assign(searchClusterLayerRef, { current: searchClusterLayer });
    Object.assign(defectSourceRef, { current: defectSource }); Object.assign(defectLayerRef, { current: defectLayer }); Object.assign(defectClusterLayerRef, { current: defectClusterLayer });
    Object.assign(defectHeatLayerRef, { current: defectHeatLayer }); Object.assign(incidentSourceRef, { current: incidentSource }); Object.assign(incidentLayerRef, { current: incidentLayer });
    Object.assign(incidentClusterLayerRef, { current: incidentClusterLayer }); Object.assign(visitBaseSourceRef, { current: visitBaseSource }); Object.assign(visitBaseLayerRef, { current: visitBaseLayer });
    Object.assign(visitPolygonSourceRef, { current: visitPolygonSource }); Object.assign(visitPolygonLayerRef, { current: visitPolygonLayer }); Object.assign(gpsSourceRef, { current: gpsSource }); Object.assign(gpsLayerRef, { current: gpsLayer });

    map.on('singleclick', (evt) => {
      const clicks = clickRef.current;
      if (clicks.entryTool && clicks.entryTool !== 'select') return;
      if (clicks.bottomTab === 'monitor' && monitorToolRef.current) return;
      const monitorLayers: VectorLayer<any>[] = [];
      if (clicks.monitorDisplay.showDefects && clicks.monitorDisplay.defectMode === 'list' && defectLayerRef.current) monitorLayers.push(defectLayerRef.current);
      if (clicks.monitorDisplay.showDefects && clicks.monitorDisplay.defectMode === 'cluster' && defectClusterLayerRef.current) monitorLayers.push(defectClusterLayerRef.current);
      if (clicks.monitorDisplay.showIncidents) { const l = clicks.monitorDisplay.incidentMode === 'cluster' ? incidentClusterLayerRef.current : incidentLayerRef.current; if (l) monitorLayers.push(l); }
      if (clicks.monitorDisplay.showVisitBases && visitBaseLayerRef.current) monitorLayers.push(visitBaseLayerRef.current);
      const monitorHit = monitorLayers.length > 0 ? map.forEachFeatureAtPixel(evt.pixel, (f) => f as Feature<Geometry>, { hitTolerance: 7, layerFilter: (layer) => monitorLayers.includes(layer as any) }) : undefined;
      if (monitorHit) {
        const children = monitorHit.get('features') as Feature<Geometry>[] | undefined;
        if (children && children.length > 1) {
          const extent = children.reduce((acc, child) => { const c = (child.getGeometry() as Point).getCoordinates(); return extendExtent(acc, [c[0], c[1], c[0], c[1]]); }, [Infinity, Infinity, -Infinity, -Infinity]);
          view.fit(extent, { padding: [90, 90, 90, 90], maxZoom: (view.getZoom() ?? 12) + 2, duration: 300 });
        } else {
          const target = children && children.length > 0 ? children[0] : monitorHit; const kind = target.get('monitorKind') as 'defect' | 'incident' | 'visitBase' | undefined; const id = target.get('monitorId') as string | undefined;
          if (kind && id) { setMonitorPopup({ kind, id, pixel: [evt.pixel[0], evt.pixel[1]] }); setIdentify(null); setSelectedFeatureId(null); return; }
        }
      }
      if (clicks.bottomTab === 'entry') {
        const draftHit = map.forEachFeatureAtPixel(evt.pixel, (f) => f as Feature<Geometry>, { hitTolerance: 7, layerFilter: (layer) => layer === draftLayerRef.current });
        if (draftHit) {
          const id = String(draftHit.getId()); const shift = (evt.originalEvent as MouseEvent | undefined)?.shiftKey;
          setSelectedDraftIds((prev) => shift ? (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]) : [id]);
          setIdentify(null); setSelectedFeatureId(null); setMonitorPopup(null); return;
        }
      }
      const hit = map.forEachFeatureAtPixel(evt.pixel, (f) => f as Feature<Geometry>, { hitTolerance: 6, layerFilter: (layer) => layer === mainLayerRef.current });
      if (hit) {
        const id = String(hit.getId());
        if (clicks.searchMode === 'filter' && clicks.searchResultIds && !clicks.searchResultIds.includes(id)) { setIdentify(null); setSelectedFeatureId(null); return; }
        setSelectedFeatureId(id);
        setIdentify(clicks.identifyMode ? { featureId: id, pixel: [evt.pixel[0], evt.pixel[1]] } : null);
        setMonitorPopup(null);
        if (clicks.bottomTab === 'entry') setSelectedDraftIds([]);
      } else { setIdentify(null); setSelectedFeatureId(null); if (clicks.bottomTab !== 'entry') setMonitorPopup(null); }
    });
    map.on('pointermove', (evt) => {
      const now = performance.now();
      if (now - lastPointerUpdateRef.current > 45) { lastPointerUpdateRef.current = now; const [lon, lat] = toLonLat(evt.coordinate); setLiveCoords([lon, lat]); }
      const tip = tooltipRef.current; if (!tip) return;
      if (evt.dragging) { tip.style.display = 'none'; return; }
      const clicks = clickRef.current; if (clicks.entryTool !== 'select' || (clicks.bottomTab === 'monitor' && monitorToolRef.current)) { tip.style.display = 'none'; return; }
      const hit = map.forEachFeatureAtPixel(evt.pixel, (f) => f as Feature<Geometry>, { hitTolerance: 5, layerFilter: (layer) => layer === mainLayerRef.current });
      if (!hit) { tip.style.display = 'none'; return; }
      const s = styleRef.current; const layerId = hit.get('layerId') as string;
      if (s.externalIds.has(layerId) && !s.externalPrefs.some((p: ExternalLayerPref) => p.layerId === layerId)) { tip.style.display = 'none'; return; }
      const schemaFields = s.typeById.get(hit.get('typeId') as string)?.schema?.fields ?? [];
      const attrKeys = Object.keys((hit.get('attrs') as Record<string, unknown> | undefined) ?? {});
      const configured = s.layerPrefs[layerId]?.tooltipFields as string[] | undefined;
      const fields: string[] = configured ?? (schemaFields.length > 0 ? schemaFields.slice(0, 4).map((f: any) => f.key) : attrKeys.slice(0, 4));
      if (fields.length === 0) { tip.style.display = 'none'; return; }
      const title = document.createElement('strong'); title.textContent = String(hit.get('businessCode') ?? ''); tip.replaceChildren(title);
      for (const key of fields) {
        const schema = schemaFields.find((f: any) => f.key === key);
        const raw = key === 'businessCode' ? hit.get('businessCode') : key === 'state' ? hit.get('state') : key === 'areaTitle' ? hit.get('areaTitle') : key === 'layerTitle' ? s.layerById.get(layerId)?.title : (hit.get('attrs') as Record<string, any> | undefined)?.[key];
        if (raw === null || raw === undefined || raw === '') continue;
        let display = String(raw);
        if (schema?.enumValues) display = schema.enumValues.find((v: any) => v.code === raw)?.title ?? display;
        if (typeof raw === 'boolean') display = raw ? t('common.yes') : t('common.no');
        const row = document.createElement('span'); row.textContent = `${schema?.title ?? (s.language === 'en' ? key : BUILTIN_LABELS[key]?.fa ?? key)}: ${display}`; tip.appendChild(row);
      }
      tip.style.display = 'flex'; tip.style.left = `${evt.pixel[0]}px`; tip.style.top = `${evt.pixel[1]}px`;
    });
    const hideTip = () => { if (tooltipRef.current) tooltipRef.current.style.display = 'none'; };
    el.addEventListener('pointerleave', hideTip);
    map.on('moveend', () => {
      const v = map.getView(); const c = v.getCenter(); if (!c) return; const zoom = v.getZoom() ?? DEFAULT_VIEW.zoom; const [lon, lat] = toLonLat(c);
      const snapshot: ViewSnapshot = { center: [lon, lat], zoom, rotation: v.getRotation() }; const next = pushViewHistory(historyRef.current, snapshot);
      if (next !== historyRef.current) setHistory(next); writeLocal('webgis.lastView', snapshot); setViewCenter([lon, lat]); setCurrentZoom(zoom);
    });
    return () => {
      el.removeEventListener('pointerleave', hideTip);
      if (gpsWatchRef.current !== null) navigator.geolocation?.clearWatch(gpsWatchRef.current); gpsWatchRef.current = null;
      basemapGenerationRef.current++; basemapHandleRef.current?.dispose(); basemapHandleRef.current = null; map.setTarget(undefined);
      mapRef.current = null; basemapGroupRef.current = null; mainSourceRef.current = null; mainLayerRef.current = null; tempSourceRef.current = null; draftSourceRef.current = null;
      draftLayerRef.current = null; searchSourceRef.current = null; searchLayerRef.current = null; searchClusterLayerRef.current = null; defectSourceRef.current = null;
      defectLayerRef.current = null; defectClusterLayerRef.current = null; defectHeatLayerRef.current = null; incidentSourceRef.current = null; incidentLayerRef.current = null;
      incidentClusterLayerRef.current = null; visitBaseSourceRef.current = null; visitBaseLayerRef.current = null; visitPolygonSourceRef.current = null; visitPolygonLayerRef.current = null;
      gpsSourceRef.current = null; gpsLayerRef.current = null; featureMapRef.current = new Map(); draftFeatureMapRef.current = new Map(); dblClickRef.current = null; appliedProfileRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const mainStyleRef = useRef(mainStyle); mainStyleRef.current = mainStyle;
  const draftStyleRef = useRef(draftStyle); draftStyleRef.current = draftStyle;

  // Basemap layer effect.
  useEffect(() => {
    const map = mapRef.current; const group = basemapGroupRef.current; if (!map || !group) return;
    const generation = ++basemapGenerationRef.current; basemapHandleRef.current?.dispose(); basemapHandleRef.current = null; group.getLayers().clear(); setBasemapError(false);
    if (!basemapKey || basemapKey === 'none') return;
    try { localStorage.setItem('webgis.lastBasemapKey', basemapKey); } catch { /* ignore */ }
    if (basemapKey.startsWith('public:')) {
      const preset = PUBLIC_BASEMAP_PRESETS.find((b) => b.key === basemapKey); if (!preset?.url) return;
      const layer = new TileLayer({ source: new XYZ({ url: preset.url, maxZoom: preset.maxZoom, crossOrigin: preset.key === 'public:osm' || preset.key === 'public:wikimedia' ? 'anonymous' : undefined }), zIndex: 0 });
      (layer as any).on('tileloaderror', () => { if (basemapGenerationRef.current === generation) setBasemapError(true); });
      group.getLayers().push(layer);
    } else if (basemapKey.startsWith('org:')) {
      const item = orgBasemaps.find((b) => b.id === basemapKey.slice(4)); if (!item) return;
      const { layer, handle } = createBasemapTileLayer(item, { isCurrent: () => basemapGenerationRef.current === generation, onTileError: () => { if (basemapGenerationRef.current === generation) setBasemapError(true); }, onConflict: () => { void queryClient.invalidateQueries({ queryKey: ['basemaps'], exact: true }); }, onForbidden: () => { void queryClient.invalidateQueries({ queryKey: ['basemaps'], exact: true }); }, onUnauthorized: () => { window.location.replace('/login?reason=session-ended'); }, onTileLoad: () => {} });
      basemapHandleRef.current = handle; group.getLayers().push(layer);
    }
    return () => { basemapHandleRef.current?.dispose(); basemapHandleRef.current = null; group.getLayers().clear(); };
  }, [basemapKey, orgBasemaps, queryClient]);
  useEffect(() => {
    if (!basemapKey || basemapKey === 'none' || !hiddenBasemapKeys.includes(basemapKey)) return;
    setBasemapKey(visibleBasemaps[0]?.key ?? 'none');
  }, [hiddenBasemapKeys, basemapKey, visibleBasemaps]);
  useEffect(() => {
    const map = mapRef.current; if (!map) return;
    if (!overviewOpen) { if (overviewControlRef.current) { map.removeControl(overviewControlRef.current); overviewControlRef.current = null; } return; }
    const osm = new TileLayer({ source: new XYZ({ url: PUBLIC_BASEMAP_PRESETS[0].url, crossOrigin: 'anonymous' }) });
    const control = new OverviewMap({ layers: [osm], collapsed: false, collapsible: false, className: 'ol-overviewmap app-overview' });
    overviewControlRef.current = control; map.addControl(control);
    return () => { map.removeControl(control); if (overviewControlRef.current === control) overviewControlRef.current = null; };
  }, [overviewOpen]);

  // Features -> vectors.
  useEffect(() => {
    const source = mainSourceRef.current; if (!source) return; source.clear(); const map = new Map<string, Feature<Geometry>>();
    for (const f of features) {
      if (!f.geometry) continue;
      try {
        const feature = GEO.readFeature({ type: 'Feature', id: f.id, geometry: f.geometry, properties: { ...(f.properties ?? {}), businessCode: f.properties?.businessCode ?? f.id } } as any, { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857' }) as Feature<Geometry>;
        feature.setId(f.id); map.set(f.id, feature); source.addFeature(feature);
      } catch { /* skip malformed geometry */ }
    }
    featureMapRef.current = map; mainLayerRef.current?.changed();
    if (!initialFitDoneRef.current && map.size > 0) { initialFitDoneRef.current = true; fitAllFeatures(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features]);
  useEffect(() => { mainLayerRef.current?.changed(); }, [layerPrefs, areaLayerVisibility, areas, thematicResult, selectedFeatureId, searchResultIds, searchMode, externalPrefs, externalIds, language]);
  useEffect(() => {
    const source = draftSourceRef.current; if (!source) return; source.clear(); const next = new Map<string, Feature<Geometry>>();
    for (const draft of drafts) {
      try {
        const feature = GEO.readFeature({ type: 'Feature', geometry: draft.geometry, properties: { name: draft.name, changeType: draft.changeType, color: DRAFT_COLORS[draft.changeType], symbolAngle: draft.symbolAngle } } as any, { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857' }) as Feature<Geometry>;
        feature.setId(draft.id); next.set(draft.id, feature); source.addFeature(feature);
      } catch { /* skip malformed draft */ }
    }
    draftFeatureMapRef.current = next; draftLayerRef.current?.changed();
  }, [drafts]);
  useEffect(() => {
    const source = searchSourceRef.current; if (!source) return; source.clear();
    if (searchResultIds) for (const id of searchResultIds) {
      const geom = featureMapRef.current.get(id)?.getGeometry(); if (!geom) continue;
      const center = featureCenter3857(featureMapRef.current.get(id)!); if (!center) continue;
      const pin = new Feature({ geometry: new Point(center) }); pin.setId(`search-${id}`); source.addFeature(pin);
    }
    searchLayerRef.current?.setVisible(searchDisplay === 'items'); searchClusterLayerRef.current?.setVisible(searchDisplay === 'clusters');
  }, [searchResultIds, searchDisplay, features]);
  useEffect(() => { searchLayerRef.current?.setVisible(searchDisplay === 'items'); searchClusterLayerRef.current?.setVisible(searchDisplay === 'clusters'); }, [searchDisplay]);

  // Monitoring sources + visibility.
  useEffect(() => {
    const defectSource = defectSourceRef.current, incidentSource = incidentSourceRef.current, baseSource = visitBaseSourceRef.current, polygonSource = visitPolygonSourceRef.current, gps = gpsSourceRef.current;
    if (!defectSource || !incidentSource || !baseSource || !polygonSource || !gps) return;
    defectSource.clear(); for (const d of visibleDefects) { const f = new Feature({ geometry: new Point(fromLonLat([d.lon, d.lat])), monitorKind: 'defect', monitorId: d.id, severity: d.severity, label: d.code, weight: d.severity === 'critical' ? 1 : d.severity === 'major' ? 0.65 : 0.35 }); f.setId(`defect-${d.id}`); defectSource.addFeature(f); }
    incidentSource.clear(); for (const i of monitoring.incidents) { const f = new Feature({ geometry: new Point(fromLonLat([i.lon, i.lat])), monitorKind: 'incident', monitorId: i.id, severity: i.severity, label: i.code }); f.setId(`incident-${i.id}`); incidentSource.addFeature(f); }
    baseSource.clear(); for (const b of monitoring.visitBases) { const f = new Feature({ geometry: new Point(fromLonLat([b.lon, b.lat])), monitorKind: 'visitBase', monitorId: b.id, label: `${language === 'en' ? b.titleEn : b.title} · ${b.progress}%` }); f.setId(`base-${b.id}`); baseSource.addFeature(f); }
    polygonSource.clear(); if (monitoring.visitPolygon) { try { polygonSource.addFeature(GEO.readFeature({ type: 'Feature', geometry: monitoring.visitPolygon, properties: {} } as any, { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857' }) as Feature<Geometry>); } catch { /* ignore */ } }
    gps.clear(); if (monitoring.gpsRoute.length > 1) gps.addFeature(new Feature({ geometry: new LineString(monitoring.gpsRoute.map((p) => fromLonLat(p))) }));
  }, [monitoring, visibleDefects, language]);
  useEffect(() => {
    defectLayerRef.current?.setVisible(monitorDisplay.showDefects && monitorDisplay.defectMode === 'list'); defectClusterLayerRef.current?.setVisible(monitorDisplay.showDefects && monitorDisplay.defectMode === 'cluster'); defectHeatLayerRef.current?.setVisible(monitorDisplay.showDefects && monitorDisplay.defectMode === 'heat');
    incidentLayerRef.current?.setVisible(monitorDisplay.showIncidents && monitorDisplay.incidentMode === 'items'); incidentClusterLayerRef.current?.setVisible(monitorDisplay.showIncidents && monitorDisplay.incidentMode === 'cluster');
    visitBaseLayerRef.current?.setVisible(monitorDisplay.showVisitBases); visitPolygonLayerRef.current?.setVisible(monitorDisplay.showVisitPolygon && !!monitoring.visitPolygon); gpsLayerRef.current?.setVisible(monitorDisplay.showGps && monitoring.gpsRoute.length > 1);
  }, [monitorDisplay, monitoring.visitPolygon, monitoring.gpsRoute]);

  // Local persistence effects.
  useEffect(() => { writeLocal('webgis.layerPrefs', layerPrefs); }, [layerPrefs]);
  useEffect(() => { writeLocal('webgis.areaLayerVisibility', areaLayerVisibility); }, [areaLayerVisibility]);
  useEffect(() => { writeLocal('webgis.externalPrefs', externalPrefs); }, [externalPrefs]);
  useEffect(() => { writeLocal('webgis.removedExternalIds', removedExternalIds); }, [removedExternalIds]);
  useEffect(() => { writeLocal('webgis.hiddenBasemaps', hiddenBasemapKeys); }, [hiddenBasemapKeys]);
  useEffect(() => { writeLocal('webgis.entry.drafts', drafts); }, [drafts]);
  useEffect(() => { writeLocal('webgis.entry.scaleLock', scaleLock); }, [scaleLock]);
  useEffect(() => { writeLocal('webgis.monitoring', monitoring); }, [monitoring]);
  useEffect(() => { setSelectedDraftIds((prev) => { const filtered = prev.filter((id) => drafts.some((d) => d.id === id)); return filtered.length === prev.length ? prev : filtered; }); }, [drafts]);
  // Spatial-entry metadata workflow: each draft carries the real entity type, area, business code and attributes before it is inserted into a private branch and posted.
  const entryEntityTypes = catalogQuery.data?.entityTypes ?? [];
  const entryAreas = areasQuery.data?.items ?? [];
  const selectedDraft = drafts.find((d) => d.id === selectedDraftIds[0]) ?? null;
  const compatibleEntryTypes = selectedDraft ? entryEntityTypes.filter((t) => t.geometryKind === selectedDraft.geometry.type) : [];
  const draftDefaults = (type: EntityType): Record<string, any> => {
    const attrs: Record<string, any> = {};
    for (const field of type.schema?.fields ?? []) {
      if (field.type === 'enum') attrs[field.key] = field.enumValues?.[0]?.code ?? '';
      else if (field.type === 'boolean') attrs[field.key] = false;
    }
    return attrs;
  };
  const suggestBusinessCode = (type: EntityType): string => {
    const prefix = ({ substation: 'SS', tower: 'TW', transformer: 'TR', line: 'LN' } as Record<string, string>)[type.code] ?? type.code.slice(0, 2).toUpperCase();
    const used = new Set(features.filter((f) => f.properties.typeId === type.id).map((f) => String(f.properties.businessCode)));
    drafts.forEach((d) => { if (d.businessCode && d.entityTypeId === type.id) used.add(d.businessCode); });
    let code = ''; let guard = 0;
    do { code = `${prefix}-${Math.floor(100 + Math.random() * 900)}`; guard += 1; } while (used.has(code) && guard < 100);
    return code;
  };
  const applyEntryType = (draftId: string, type: EntityType) => {
    commitDrafts((current) => current.map((d) => d.id === draftId ? {
      ...d, entityTypeId: type.id, attrs: Object.keys(d.attrs ?? {}).length ? d.attrs : draftDefaults(type),
      businessCode: d.businessCode || suggestBusinessCode(type), areaId: d.areaId || entryAreas[0]?.id,
    } : d));
  };
  const updateDraft = (draftId: string, patch: Partial<DraftFeature>) => commitDrafts((current) => current.map((d) => d.id === draftId ? { ...d, ...patch } : d));
  useEffect(() => {
    if (bottomTab !== 'entry' || drafts.length === 0) return;
    if (!drafts.some((d) => selectedDraftIds.includes(d.id))) setSelectedDraftIds([drafts[drafts.length - 1].id]);
  }, [bottomTab, drafts, selectedDraftIds]);
  useEffect(() => {
    if (bottomTab !== 'entry' || !selectedDraft || selectedDraft.entityTypeId) return;
    if (compatibleEntryTypes.length === 1) applyEntryType(selectedDraft.id, compatibleEntryTypes[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bottomTab, selectedDraft?.id, selectedDraft?.entityTypeId, entryEntityTypes.length, entryAreas.length]);

  const finalizeEntryDrafts = async () => {
    if (postingDrafts) return;
    if (drafts.length === 0) { message.info('هیچ پیش‌نویسی برای ثبت وجود ندارد'); return; }
    for (const draft of drafts) {
      if (!draft.entityTypeId || !draft.areaId || !String(draft.businessCode ?? '').trim()) {
        setSelectedDraftIds([draft.id]);
        message.warning(`برای «${draft.name}» نوع عارضه، امور و کد کسب‌وکار را کامل کنید`); return;
      }
      const type = entryEntityTypes.find((t) => t.id === draft.entityTypeId);
      if (!type || type.geometryKind !== draft.geometry.type) { setSelectedDraftIds([draft.id]); message.warning(`نوع عارضه انتخاب‌شده با هندسه «${draft.name}» سازگار نیست`); return; }
      const missing = (type.schema?.fields ?? []).filter((f) => f.required && (draft.attrs?.[f.key] === undefined || draft.attrs?.[f.key] === null || draft.attrs?.[f.key] === '')).map((f) => f.title);
      if (missing.length > 0) { setSelectedDraftIds([draft.id]); message.warning(`فیلدهای الزامی «${type.title}» را کامل کنید: ${missing.join('، ')}`); return; }
    }
    setPostingDrafts(true);
    let branchId: string | null = null;
    try {
      const branch = await api<{ branch: { id: string } }>('/api/v1/versions/branches', { method: 'POST', body: { name: `درج مکانی ${new Date().toLocaleString('fa-IR')}` } });
      branchId = branch.branch.id;
      let lastCreated: { id: string } | null = null;
      for (const draft of drafts) {
        lastCreated = await api<{ id: string }>('/api/v1/features', { method: 'POST', body: {
          branchId, typeId: draft.entityTypeId, areaId: draft.areaId, businessCode: String(draft.businessCode).trim(), attrs: draft.attrs ?? {}, geometry: draft.geometry,
        } });
      }
      const reconciled = await api<{ planId: string | null; targetRevision: number; conflicts: unknown[] }>(`/api/v1/versions/branches/${branchId}/reconcile`, { method: 'POST', body: { branchId } });
      if (!reconciled.planId || (reconciled.conflicts?.length ?? 0) > 0) {
        throw new Error('در انتشار نسخه تداخل ایجاد شد؛ پیش‌نویس‌ها حفظ شدند. لطفاً دوباره تلاش کنید.');
      }
      await api(`/api/v1/versions/branches/${branchId}/post`, { method: 'POST', body: { planId: reconciled.planId, targetRevision: reconciled.targetRevision } });
      message.success(`${drafts.length.toLocaleString('fa-IR')} عارضه در نسخه ${(reconciled.targetRevision + 1).toLocaleString('fa-IR')} ثبت و منتشر شد`);
      const createdId = lastCreated?.id;
      commitDrafts([]); setSelectedDraftIds([]);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['catalog'] }), queryClient.invalidateQueries({ queryKey: ['features'] })]);
      await featuresQuery.refetch();
      if (createdId) window.setTimeout(() => {
        setSelectedFeatureId(createdId); fitFeatureIds([createdId], 17, 350);
        setIdentify({ featureId: createdId, pixel: [420, 170] });
      }, 550);
      setBottomTab(null);
    } catch (error) {
      showApiError(error);
      if (branchId) { try { await api(`/api/v1/versions/branches/${branchId}`, { method: 'DELETE' }); } catch { /* keep error visible */ } }
    } finally { setPostingDrafts(false); }
  };

  useEffect(() => { if (selectedFeatureId && featuresQuery.isSuccess && !featuresQuery.isFetching && !features.some((f) => f.id === selectedFeatureId)) { setSelectedFeatureId(null); setIdentify(null); } }, [features, featuresQuery.isFetching, featuresQuery.isSuccess, selectedFeatureId]);
  useEffect(() => {
    if (searchableLayers.length === 0) return;
    setConditions((prev) => prev.map((c) => c.layerId && searchableLayers.some((l) => l.id === c.layerId) ? c : { ...c, layerId: searchableLayers[0].id, fieldKey: 'businessCode', operator: 'contains', value: '' }));
    setStyleLayerId((prev) => prev && layerById.has(prev) ? prev : searchableLayers[0]?.id ?? null);
    setTargetLayerId((prev) => prev && layerById.has(prev) ? prev : searchableLayers[0]?.id ?? null);
  }, [searchableLayers, layerById]);

  function fitAllFeatures(): boolean {
    const map = mapRef.current; if (!map) return false; let combined: number[] | null = null;
    for (const f of featureMapRef.current.values()) {
      if (styleRef.current.searchMode === 'filter' && styleRef.current.searchResultIds && !styleRef.current.searchResultIds.includes(String(f.getId()))) continue;
      const g = f.getGeometry(); if (!g) continue; combined = combined ? extendExtent(combined, g.getExtent()) : g.getExtent().slice();
    }
    if (!combined) return false; map.getView().fit(combined, { padding: [90, 90, 90, 90], maxZoom: 16, duration: 0 }); return true;
  }
  function fitFeatureIds(ids: string[], maxZoom = 16, duration = 350): boolean {
    const map = mapRef.current; if (!map) return false; let combined: number[] | null = null;
    for (const id of ids) { const e = featureMapRef.current.get(id)?.getGeometry()?.getExtent(); if (e) combined = combined ? extendExtent(combined, e) : e.slice(); }
    if (!combined) return false; map.getView().fit(combined, { padding: [100, 100, 100, 100], maxZoom, duration }); return true;
  }
  const clearTempGraphics = () => {
    tempSourceRef.current?.clear(); setMeasureMode(null); setMeasureText(null); setRectZoomActive(false);
    searchSourceRef.current?.clear(); setSearchResultIds(null); setSearchSummary(null); setSearchError(null); setSearchDisplay('items');
    if (bottomTab === 'results') setBottomTab(null);
  };
  const goHistory = (direction: -1 | 1) => {
    const result = stepViewHistory(historyRef.current, direction); if (!result.view) return; setHistory(result.history);
    mapRef.current?.getView().animate({ center: fromLonLat(result.view.center), zoom: result.view.zoom, rotation: result.view.rotation, duration: 260 });
  };

  // Spatial entry draw interaction.
  useEffect(() => {
    const map = mapRef.current, draftSource = draftSourceRef.current, vectorSource = mainSourceRef.current;
    if (!map || !draftSource || !vectorSource || bottomTab !== 'entry' || entryTool === 'select' || entryTool === 'editVertex' || entryTool === 'move' || scaleLockedNow) return;
    let drawType: any = entryTool; let geometryFunction: any;
    if (entryTool === 'Rectangle') { drawType = 'Circle'; geometryFunction = createBox(); } else if (entryTool === 'Circle') drawType = 'Circle'; else if (entryTool === 'PointOnLine') drawType = 'Point';
    const draw = new Draw({ type: drawType, geometryFunction }); dblClickRef.current?.setActive(false);
    const snaps: Snap[] = []; if (snapEnabled) { const s1 = new Snap({ source: vectorSource, pixelTolerance: 12 }); map.addInteraction(s1); snaps.push(s1); const s2 = new Snap({ source: draftSource, pixelTolerance: 12 }); map.addInteraction(s2); snaps.push(s2); }
    draw.on('drawend', (evt) => {
      if (evt.feature.getGeometry() instanceof Circle && entryTool === 'Circle') evt.feature.setGeometry(fromCircle(evt.feature.getGeometry() as Circle, 64));
      const geometry = evt.feature.getGeometry(); if (!geometry) return;
      if (entryTool === 'PointOnLine' && geometry.getType() === 'Point') {
        const coordinate = (geometry as Point).getCoordinates(); let best: number[] | null = null; let bestPx = Infinity; const pixel = map.getPixelFromCoordinate(coordinate);
        if (pixel) vectorSource.getFeatures().forEach((f) => {
          const g = f.getGeometry(); if (!g || !(g.getType() === 'LineString' || g.getType() === 'MultiLineString' || g.getType() === 'Polygon' || g.getType() === 'MultiPolygon')) return;
          const closest = (g as any).getClosestPoint?.(coordinate) as number[] | undefined; if (!closest) return; const p = map.getPixelFromCoordinate(closest); if (!p) return;
          const d = Math.hypot(p[0] - pixel[0], p[1] - pixel[1]); if (d < bestPx) { bestPx = d; best = closest; }
        });
        if (best && bestPx <= 18) (geometry as Point).setCoordinates(best);
      }
      let geo = GEO.writeGeometryObject(geometry, { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857', decimals: 7 }) as unknown as GeoGeometry;
      if (orthoMode !== 'free' && (entryTool === 'LineString' || entryTool === 'Polygon')) geo = constrainOrtho(geo, orthoMode);
      const labels: Record<string, string> = { Point: t('map.entry.point'), LineString: t('map.entry.line'), Polygon: t('map.entry.polygon'), Rectangle: t('map.entry.rectangle'), Circle: t('map.entry.circle'), PointOnLine: t('map.entry.pointOnLine') };
      commitDrafts((current) => [...current, { id: newId('draft'), name: `${labels[entryTool] ?? entryTool} ${language === 'en' ? current.length + 1 : (current.length + 1).toLocaleString('fa-IR')}`, geometry: geo, changeType: 'new', color: DRAFT_COLORS.new, symbolAngle: 0, sourceLayerId: targetLayerId, createdAt: Date.now() }]);
    });
    map.addInteraction(draw);
    return () => { map.removeInteraction(draw); snaps.forEach((s) => map.removeInteraction(s)); dblClickRef.current?.setActive(true); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryTool, bottomTab, orthoMode, snapEnabled, scaleLockedNow]);

  // Modify / Translate selected drafts.
  useEffect(() => {
    const map = mapRef.current; if (!map || bottomTab !== 'entry' || scaleLockedNow || selectedDraftIds.length === 0 || (entryTool !== 'editVertex' && entryTool !== 'move')) return;
    const selected = selectedDraftIds.map((id) => draftFeatureMapRef.current.get(id)).filter((f): f is Feature<Geometry> => !!f); if (selected.length === 0) return;
    const applyChanges = (featuresChanged: Feature<Geometry>[]) => {
      const byId = new Map(featuresChanged.map((f) => [String(f.getId()), f]));
      commitDrafts((current) => current.map((d) => { const g = byId.get(d.id)?.getGeometry(); if (!g) return d; return { ...d, geometry: GEO.writeGeometryObject(g, { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857', decimals: 7 }) as unknown as GeoGeometry, changeType: 'edited', color: DRAFT_COLORS.edited }; }));
    };
    if (entryTool === 'editVertex') { const modify = new Modify({ features: new Collection(selected), pixelTolerance: 10 }); modify.on('modifyend', (evt) => applyChanges(evt.features.getArray() as Feature<Geometry>[])); map.addInteraction(modify); return () => { map.removeInteraction(modify); }; }
    const translate = new Translate({ features: new Collection(selected), hitTolerance: 8 }); translate.on('translateend', (evt) => applyChanges(evt.features.getArray() as Feature<Geometry>[])); map.addInteraction(translate); return () => { map.removeInteraction(translate); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryTool, selectedDraftIds.join('|'), bottomTab, scaleLockedNow]);

  // Measurement draw.
  useEffect(() => {
    const map = mapRef.current, source = tempSourceRef.current; if (!map || !source || !measureMode) return;
    const drawType = measureMode === 'area' ? 'Polygon' : measureMode === 'distance' ? 'LineString' : 'Point';
    const draw = new Draw({ type: drawType, source }); dblClickRef.current?.setActive(false);
    draw.on('drawend', (evt) => {
      const geom = evt.feature.getGeometry(); if (!geom) return;
      if (measureMode === 'distance') {
        const meters = getLength(geom as LineString, { projection: 'EPSG:3857' });
        const value = meters >= 1000 ? (meters / 1000).toLocaleString(language === 'en' ? 'en-US' : 'fa-IR', { maximumFractionDigits: 2 }) : Math.round(meters).toLocaleString(language === 'en' ? 'en-US' : 'fa-IR');
        const unit = meters >= 1000 ? (language === 'en' ? 'km' : 'کیلومتر') : (language === 'en' ? 'm' : 'متر');
        const text = language === 'en' ? `Distance: ${value} ${unit}` : `فاصله: ${value} ${unit}`;
        setMeasureText(text); message.info(text);
      } else if (measureMode === 'area') {
        const sqMeters = getArea(geom as any, { projection: 'EPSG:3857' });
        const useKm = sqMeters >= 1_000_000; const value = useKm ? sqMeters / 1_000_000 : sqMeters;
        const formatted = value.toLocaleString(language === 'en' ? 'en-US' : 'fa-IR', { maximumFractionDigits: 2 });
        const unit = useKm ? (language === 'en' ? 'km²' : 'کیلومترمربع') : (language === 'en' ? 'm²' : 'مترمربع');
        const text = language === 'en' ? `Area: ${formatted} ${unit}` : `مساحت: ${formatted} ${unit}`;
        setMeasureText(text); message.info(text);
      } else {
        const [lon, lat] = toLonLat((geom as Point).getCoordinates()); const coord = (geom as Point).getCoordinates();
        const label = new Feature({ geometry: new Point(coord), name: `${lat.toFixed(5)}, ${lon.toFixed(5)}` }); label.set('measurePoint', true); source.addFeature(label);
        const text = language === 'en' ? `Location: ${lat.toFixed(6)}, ${lon.toFixed(6)}` : `مکان: ${lat.toFixed(6)} , ${lon.toFixed(6)}`; setMeasureText(text); message.info(text);
      }
      setMeasureMode(null);
    });
    map.addInteraction(draw); return () => { map.removeInteraction(draw); dblClickRef.current?.setActive(true); };
  }, [measureMode, language]);

  // Rectangle zoom.
  useEffect(() => {
    const map = mapRef.current; if (!map || !rectZoomActive) return;
    const drag = new DragZoom({ out: false, duration: 250, className: 'ol-dragzoom app-dragzoom' }); map.addInteraction(drag);
    const finish = () => setRectZoomActive(false); drag.on('boxend', finish);
    return () => { drag.un('boxend', finish); try { map.removeInteraction(drag); } catch { /* already removed */ } };
  }, [rectZoomActive]);

  // Monitoring draw (visit polygon / manual GPS route).
  useEffect(() => {
    const map = mapRef.current; if (!map || !monitorTool || bottomTab !== 'monitor') return;
    const draw = new Draw({ type: monitorTool === 'drawVisit' ? 'Polygon' : 'LineString' }); dblClickRef.current?.setActive(false);
    draw.on('drawend', (evt) => {
      const geometry = evt.feature.getGeometry(); if (!geometry) return;
      if (monitorTool === 'drawVisit') {
        const geo = GEO.writeGeometryObject(geometry, { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857', decimals: 7 }) as unknown as GeoGeometry;
        setMonitoring((prev) => ({ ...prev, visitPolygon: geo })); setMonitorDisplayPersisted((prev) => ({ ...prev, showVisitPolygon: true, spatialDefectFilter: true })); message.success(t('map.monitor.visitDrawn'));
      } else {
        const route = (geometry as LineString).getCoordinates().map((c) => { const [lon, lat] = toLonLat(c); return [lon, lat] as [number, number]; });
        setMonitoring((prev) => ({ ...prev, gpsRoute: route })); setMonitorDisplayPersisted((prev) => ({ ...prev, showGps: true })); message.success(t('map.monitor.gpsDrawn'));
      }
      setMonitorTool(null);
    });
    map.addInteraction(draw); return () => { map.removeInteraction(draw); dblClickRef.current?.setActive(true); };
  }, [monitorTool, bottomTab]);

  // Escape / undo / redo keyboard shortcuts.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setIdentify(null); setSelectedFeatureId(null); setMonitorPopup(null); setMeasureMode(null); setRectZoomActive(false); setMonitorTool(null); if (bottomTab === 'entry' && entryTool !== 'select') setEntryTool('select'); return; }
      if (isEditableElement(event.target) || bottomTab !== 'entry') return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) redoDrafts(); else undoDrafts(); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); redoDrafts(); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [bottomTab, entryTool]);

  const updateLayerPref = (layerId: string, patch: Partial<LayerPref>) => setLayerPrefs((prev) => ({ ...prev, [layerId]: { ...(prev[layerId] ?? {}), ...patch } }));
  const profileUpdates = (): MapProfileContent | null => {
    const map = mapRef.current; if (!map) return null; const view = map.getView(); const center = view.getCenter(); if (!center) return null; const [lon, lat] = toLonLat(center);
    const size = map.getSize(); const extent = size ? transformExtent(view.calculateExtent(size), 'EPSG:3857', 'EPSG:4326') : undefined;
    const visibility: Record<string, boolean> = {}; const hiddenLayerCodes: string[] = [];
    for (const l of layers) { const v = layerPrefs[l.id]?.visible !== false; visibility[l.id] = v; if (!v) hiddenLayerCodes.push(l.code); }
    const style: Record<string, LayerStyle> = {}; const opacity: Record<string, number> = {}; const labels: Record<string, LabelConfig> = {}; const tooltipFields: Record<string, string[]> = {};
    for (const [id, pref] of Object.entries(layerPrefs)) { if (pref.style) style[id] = pref.style; if (typeof pref.opacity === 'number') opacity[id] = pref.opacity; if (pref.label) labels[id] = pref.label; if (pref.tooltipFields) tooltipFields[id] = pref.tooltipFields; }
    const thematic: ThematicConfig | null = thematicState.enabled && thematicState.field1 ? { field1: thematicState.field1, field2: thematicState.field2 } : null;
    return { version: 1, center: [lon, lat], zoom: view.getZoom() ?? DEFAULT_VIEW.zoom, rotation: view.getRotation(), extent: extent?.map((n) => Number(n.toFixed(7))), basemapKey, basemapId: basemapKey.startsWith('org:') ? basemapKey.slice(4) : null, layerIds: layers.map((l) => l.id), visibility, areaLayerVisibility, hiddenLayerCodes, style, opacity, labels, tooltipFields, thematic, monitoring: monitorDisplay };
  };
  const applyProfile = (profile: MapProfile) => {
    const map = mapRef.current; if (!map) return; const content = parseProfileContent(profile.content); const view = map.getView();
    const center = Array.isArray(content.center) && content.center.length === 2 && content.center.every((n) => typeof n === 'number' && Number.isFinite(n)) ? content.center : null;
    const extent = Array.isArray(content.extent) && content.extent.length === 4 && content.extent.every((n) => typeof n === 'number' && Number.isFinite(n)) ? content.extent : null;
    if (center) { view.setCenter(fromLonLat(center)); if (typeof content.zoom === 'number') view.setZoom(clampZoom(content.zoom)); if (typeof content.rotation === 'number') view.setRotation(content.rotation); if (extent && typeof content.zoom !== 'number') view.fit(transformExtent(extent, 'EPSG:4326', 'EPSG:3857'), { padding: [40, 40, 40, 40], maxZoom: 16 }); }
    else if (extent) view.fit(transformExtent(extent, 'EPSG:4326', 'EPSG:3857'), { padding: [40, 40, 40, 40], maxZoom: 16 });
    const nextBasemap = typeof content.basemapKey === 'string' ? content.basemapKey : content.basemapKey === null ? 'none' : content.basemapId ? `org:${content.basemapId}` : null;
    if (nextBasemap && !hiddenBasemapKeys.includes(nextBasemap)) setBasemapKey(nextBasemap);
    const nextPrefs: Record<string, LayerPref> = {}; const visibility = content.visibility && typeof content.visibility === 'object' ? content.visibility : null; const styles = content.style && typeof content.style === 'object' ? content.style : {};
    for (const layer of layers) {
      const pref: LayerPref = {}; if (visibility && layer.id in visibility) pref.visible = visibility[layer.id] !== false; if (styles[layer.id] && typeof styles[layer.id] === 'object') pref.style = styles[layer.id] as LayerStyle;
      if (content.opacity && typeof content.opacity[layer.id] === 'number') pref.opacity = content.opacity[layer.id]; if (content.labels && content.labels[layer.id]) pref.label = content.labels[layer.id]; if (content.tooltipFields && Array.isArray(content.tooltipFields[layer.id])) pref.tooltipFields = content.tooltipFields[layer.id];
      if (Object.keys(pref).length > 0) nextPrefs[layer.id] = pref;
    }
    setLayerPrefs(nextPrefs); setAreaLayerVisibility(content.areaLayerVisibility && typeof content.areaLayerVisibility === 'object' ? content.areaLayerVisibility : {});
    setThematicState((prev) => content.thematic ? { enabled: true, layerId: null, field1: content.thematic!.field1, field2: content.thematic!.field2 ?? null } : { ...prev, enabled: false });
    if (content.monitoring) setMonitorDisplay((prev) => ({ ...prev, ...content.monitoring })); setActiveProfileId(profile.id); initialFitDoneRef.current = true;
  };
  const saveProfileNow = async () => {
    const name = normalizeProfileName(saveProfileName); if (!name) { message.warning(t('map.profiles.name')); return; } const updates = profileUpdates(); if (!updates) return;
    const existing = findOwnProfileByName(ownProfiles, name); const content = buildProfileContent(parseProfileContent(existing?.content), updates); setSavingProfile(true);
    try {
      let savedId: string;
      if (existing) { await api(`/api/v1/profiles/${existing.id}/content`, { method: 'PUT', body: { content } }); savedId = existing.id; }
      else { const created = await api<MapProfile>('/api/v1/profiles', { method: 'POST', body: { name, description: '', content, isDefault: ownProfiles.length === 0 } }); savedId = created.id; }
      await queryClient.invalidateQueries({ queryKey: ['profiles'] }); setActiveProfileId(savedId); setSaveProfileOpen(false); setSearchParams({ profile: savedId }, { replace: true }); message.success(t('map.profiles.saved'));
    } catch (error) { showApiError(error); } finally { setSavingProfile(false); }
  };
  const quickSaveProfile = async () => {
    if (!activeProfile || activeProfile.isSystem || !activeProfile.isOwner) { setSaveProfileName(''); setSaveProfileOpen(true); return; } if (savingProfile) return;
    const updates = profileUpdates(); if (!updates) return; const content = buildProfileContent(parseProfileContent(activeProfile.content), updates); setSavingProfile(true);
    try { await api(`/api/v1/profiles/${activeProfile.id}/content`, { method: 'PUT', body: { content } }); await queryClient.invalidateQueries({ queryKey: ['profiles'] }); message.success(t('map.profiles.saved')); } catch (error) { showApiError(error); } finally { setSavingProfile(false); }
  };
  const copyProfile = async (profile: MapProfile) => {
    try { if (profile.isSystem) await api('/api/v1/profiles/copy-system', { method: 'POST', body: { name: `${profile.name} - ${language === 'en' ? 'copy' : 'کپی'}`, makeDefault: false } }); else await api(`/api/v1/profiles/${profile.id}/copy`, { method: 'POST', body: { name: `${profile.name} - ${language === 'en' ? 'copy' : 'کپی'}` } }); await queryClient.invalidateQueries({ queryKey: ['profiles'] }); message.success(t('map.profiles.copied')); } catch (error) { showApiError(error); }
  };
  const deleteProfile = (profile: MapProfile) => { modal.confirm({ title: `${t('common.delete')} · ${profile.name}`, okText: t('common.delete'), cancelText: t('common.cancel'), okButtonProps: { danger: true }, onOk: async () => { try { await api('/api/v1/profiles', { method: 'DELETE', body: { ids: [profile.id] } }); await queryClient.invalidateQueries({ queryKey: ['profiles'] }); if (activeProfileId === profile.id) { setActiveProfileId(null); setSearchParams({}, { replace: true }); } message.success(t('map.profiles.deleted')); } catch (error) { showApiError(error); } } }); };
  const setDefaultProfile = async (profile: MapProfile) => { try { await api(`/api/v1/profiles/${profile.id}`, { method: 'PUT', body: { name: profile.name, description: profile.description ?? '', isDefault: true } }); await queryClient.invalidateQueries({ queryKey: ['profiles'] }); message.success(t('map.profiles.defaultSet')); } catch (error) { showApiError(error); } };

  useEffect(() => {
    if (!catalog || !mapRef.current || !canProfiles || profilesQuery.isLoading) return;
    const requested = searchParams.get('profile'); const key = requested ? `req:${requested}` : 'startup'; if (appliedProfileRef.current === key) return;
    const target = requested ? profiles.find((p) => p.id === requested) ?? null : profiles.find((p) => p.isDefault && p.isOwner) ?? systemProfile ?? null;
    appliedProfileRef.current = key; if (target) applyProfile(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, canProfiles, profilesQuery.isLoading, profilesQuery.data, catalog]);

  // Search actions.
  const runSearch = () => {
    setSearchError(null);
    try {
      let matches: GeoFeature[]; let summary: string;
      if (searchMode === 'filter') {
        const valid = conditions.filter((c) => c.layerId && c.value.trim() !== ''); if (valid.length === 0) { setSearchError(t('map.search.error')); return; }
        matches = combineMatchSets(valid.map((c) => runSimpleSearch(features, { layerId: c.layerId, fieldKey: c.fieldKey, operator: c.operator, value: c.value }, searchCtx)), combinator);
        summary = valid.map((c) => `${layerById.get(c.layerId)?.title ?? ''}: ${c.fieldKey} ${SEARCH_OPERATOR_LABELS[c.operator]} ${c.value}`).join(` ${combinator} `);
      } else {
        if (!queryText.trim()) { setSearchError(t('map.search.error')); return; }
        matches = runAdvancedSearch(features, queryText, queryLayerId, searchCtx); summary = `${queryLayerId ? layerById.get(queryLayerId)?.title ?? '' : t('map.search.layerAll')} · ${queryText.trim()}`;
      }
      setSearchResultIds(matches.map((f) => f.id)); setSearchSummary(summary); setBottomTab('results'); setPanel(null); setSelectedFeatureId(null); setIdentify(null);
      if (matches.length > 0) { window.setTimeout(() => fitFeatureIds(matches.map((f) => f.id), 16, 350), 0); message.success(t('map.search.resultCount', { count: matches.length })); } else message.info(t('map.search.noResults'));
    } catch (error) { setSearchError(error instanceof Error ? error.message : t('map.search.error')); setSearchResultIds(null); setSearchSummary(null); }
  };
  const clearSearch = () => { setSearchResultIds(null); setSearchSummary(null); setSearchError(null); searchSourceRef.current?.clear(); if (bottomTab === 'results') setBottomTab(null); };
  const selectSearchRow = (id: string) => { setSelectedFeatureId(id); fitFeatureIds([id], 16, 300); const f = featureMapRef.current.get(id); const c = f ? featureCenter3857(f) : null; const p = c ? mapRef.current?.getPixelFromCoordinate(c) : null; setIdentify({ featureId: id, pixel: (p as [number, number]) ?? [360, 160] }); };
  // Spatial entry editing actions.
  const selectedDrafts = useMemo(() => drafts.filter((d) => selectedDraftIds.includes(d.id)), [drafts, selectedDraftIds]);
  const editSelected = (transform: (draft: DraftFeature) => DraftFeature[]) => { if (selectedDrafts.length === 0) { message.warning(t('map.entry.noSelection')); return; } commitDrafts((current) => current.flatMap((d) => selectedDraftIds.includes(d.id) ? transform(d) : [d])); };
  const markEdited = (draft: DraftFeature, geometry = draft.geometry): DraftFeature => ({ ...draft, geometry, changeType: 'edited', color: DRAFT_COLORS.edited });
  const rotateSelected = () => { editSelected((d) => [markEdited(d, rotateGeometry(d.geometry, angleInput))]); message.success(t('map.entry.rotated')); };
  const applySymbolAngle = () => { const points = selectedDrafts.filter((d) => d.geometry.type === 'Point'); if (points.length === 0) { message.warning(t('map.entry.needPoint')); return; } editSelected((d) => [d.geometry.type === 'Point' ? { ...d, symbolAngle: angleInput, changeType: 'edited', color: DRAFT_COLORS.edited } : d]); };
  const alignSymbolAngle = () => {
    const points = selectedDrafts.filter((d) => d.geometry.type === 'Point'); if (points.length === 0) { message.warning(t('map.entry.needPoint')); return; }
    const lines: [number, number][][] = []; for (const d of drafts) if (d.geometry.type === 'LineString') lines.push(d.geometry.coordinates); for (const f of features) if (f.geometry?.type === 'LineString') lines.push(f.geometry.coordinates);
    if (lines.length === 0) { message.warning(t('map.entry.needLine')); return; }
    let chosen = 0;
    commitDrafts((current) => current.map((d) => {
      if (!selectedDraftIds.includes(d.id) || d.geometry.type !== 'Point') return d; const [cx, cy] = d.geometry.coordinates as [number, number]; let bestAngle = 0; let bestDist = Infinity;
      for (const coords of lines) for (let i = 0; i < coords.length - 1; i++) { const [x1, y1] = coords[i], [x2, y2] = coords[i + 1]; const d2 = (((x1 + x2) / 2) - cx) ** 2 + (((y1 + y2) / 2) - cy) ** 2; if (d2 < bestDist) { bestDist = d2; bestAngle = Math.atan2((x2 - x1) * Math.cos(cy * Math.PI / 180), y2 - y1) * 180 / Math.PI; } }
      chosen = Math.round(bestAngle); return { ...d, symbolAngle: chosen, changeType: 'edited', color: DRAFT_COLORS.edited };
    }));
    setAngleInput(chosen); message.success(t('map.entry.angleAligned'));
  };
  const offsetSelected = (side: 'left' | 'right' | 'both') => {
    const lines = selectedDrafts.filter((d) => d.geometry.type === 'LineString'); if (lines.length === 0) { message.warning(t('map.entry.needLine')); return; }
    const clones: DraftFeature[] = []; for (const line of lines) { for (const sign of side === 'both' ? [1, -1] : [side === 'left' ? 1 : -1]) clones.push({ ...line, id: newId('draft'), name: `${line.name} ${side === 'both' ? (sign > 0 ? 'L' : 'R') : side}`, geometry: { type: 'LineString', coordinates: offsetLine(line.geometry.coordinates as [number, number][], sign * offsetMeters) }, changeType: 'new', color: DRAFT_COLORS.new, createdAt: Date.now() }); }
    commitDrafts((current) => [...current, ...clones]); message.success(t('map.entry.offsetDone'));
  };
  const mergeSelected = () => { const result = mergePolygonDrafts(selectedDrafts, () => newId('draft')); if (!result) { message.warning(t('map.entry.needPolygons')); return; } commitDrafts((current) => [...current.filter((d) => !selectedDraftIds.includes(d.id)), result.merged]); setSelectedDraftIds([result.merged.id]); message.success(t('map.entry.mergedMsg')); };
  const copySelected = () => { if (selectedDrafts.length === 0) { message.warning(t('map.entry.noSelection')); return; } const clones = selectedDrafts.map((d) => ({ ...d, id: newId('draft'), name: `${d.name} ${language === 'en' ? 'copy' : 'کپی'}`, geometry: translateGeometryMeters(d.geometry, 60, 0), changeType: 'new' as const, color: DRAFT_COLORS.new, createdAt: Date.now() })); commitDrafts((current) => [...current, ...clones]); setSelectedDraftIds(clones.map((c) => c.id)); };
  const moveSelected = () => editSelected((d) => [markEdited(d, translateGeometryMeters(d.geometry, moveDx, moveDy))]);
  const applyPattern = () => { if (selectedDrafts.length === 0) { message.warning(t('map.entry.noSelection')); return; } const clones = patternDrafts(selectedDrafts, patternRows, patternCols, patternDx, patternDy, () => newId('draft')); commitDrafts((current) => [...current, ...clones]); if (clones.length > 0) setSelectedDraftIds(clones.map((c) => c.id)); };
  const clearQueue = () => { if (drafts.length === 0) return; modal.confirm({ title: t('map.entry.clearQueue'), content: t('map.entry.clearConfirm'), okText: t('common.clear'), cancelText: t('common.cancel'), okButtonProps: { danger: true }, onOk: () => { commitDrafts([]); setSelectedDraftIds([]); } }); };

  // External layers.
  async function bytesOf(files: File[]): Promise<{ name: string; data: Uint8Array }[]> {
    const entries: { name: string; data: Uint8Array }[] = [];
    for (const file of files) entries.push({ name: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name, data: new Uint8Array(await file.arrayBuffer()) });
    return entries;
  }
  const uploadExternalFiles = async (files: File[], kind: 'package' | 'folder') => {
    if (files.length === 0 || uploadingExternal) return; setUploadingExternal(true);
    try {
      let blob: Blob; let filename: string; let title: string;
      if (kind === 'package' && files.length === 1 && /\.(zip|kml|kmz|geojson|json)$/i.test(files[0].name)) { blob = files[0]; filename = files[0].name; title = files[0].name.replace(/\.[^.]+$/, ''); }
      else {
        if (kind === 'package' && files.every((f) => !/\.(zip|shp|shx|dbf|prj|cpg|kml|kmz|geojson|json)$/i.test(f.name))) throw new Error(t('map.external.pkgHint'));
        const entries = await bytesOf(files); const zipBytes = createZip(entries); blob = new Blob([zipBytes as BlobPart], { type: 'application/zip' }); filename = `upload-${Date.now()}.zip`; const root = entries[0]?.name.split('/')[0] || files[0].name.replace(/\.[^.]+$/, ''); title = root.replace(/\.gdb$/i, '') || 'external';
      }
      const form = new FormData(); form.append('file', blob, filename); form.append('title', title.slice(0, 180));
      const result = await uploadApi<{ layerId: string; title: string; featureCount: number }>('/api/v1/import/layers', form);
      setExternalPrefs((prev) => [...prev, { layerId: result.layerId, title: result.title || title, filename, color: '#0284c7', visible: true, createdAtUtc: new Date().toISOString() }]);
      setRemovedExternalIds((prev) => prev.filter((id) => id !== result.layerId)); setLayerPrefs((prev) => ({ ...prev, [result.layerId]: { ...(prev[result.layerId] ?? {}), visible: true } }));
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['catalog'] }), queryClient.invalidateQueries({ queryKey: ['features'] })]);
      message.success(t('map.external.uploadSuccess', { title: result.title || title, count: result.featureCount }));
    } catch (error) { showApiError(error); } finally { setUploadingExternal(false); }
  };
  const fitExternalLayerById = (layerId: string): boolean => fitFeatureIds(features.filter((f) => f.properties.layerId === layerId).map((f) => f.id), 16, 350);
  const handleExternalInput = (event: React.ChangeEvent<HTMLInputElement>, kind: 'package' | 'folder') => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void uploadExternalFiles(files, kind); };
  const updateExternal = (layerId: string, patch: Partial<ExternalLayerPref>) => { setExternalPrefs((prev) => prev.map((p) => p.layerId === layerId ? { ...p, ...patch } : p)); if (patch.visible !== undefined) updateLayerPref(layerId, { visible: patch.visible }); };
  const removeExternal = (layerId: string) => { setExternalPrefs((prev) => prev.filter((p) => p.layerId !== layerId)); setRemovedExternalIds((prev) => prev.includes(layerId) ? prev : [...prev, layerId]); setLayerPrefs((prev) => ({ ...prev, [layerId]: { ...(prev[layerId] ?? {}), visible: false } })); };

  // GPS + monitoring helpers.
  const stopGpsTracking = () => { if (gpsWatchRef.current !== null) navigator.geolocation?.clearWatch(gpsWatchRef.current); gpsWatchRef.current = null; setGpsTracking(false); };
  const startGpsTracking = () => {
    if (!navigator.geolocation) { message.warning(t('map.monitor.gpsUnsupported')); return; } if (gpsWatchRef.current !== null) { stopGpsTracking(); message.info(t('map.monitor.gpsStopped')); return; }
    setGpsTracking(true); message.info(t('map.monitor.gpsStarted'));
    gpsWatchRef.current = navigator.geolocation.watchPosition((position) => { const point: [number, number] = [position.coords.longitude, position.coords.latitude]; setMonitoring((prev) => { const last = prev.gpsRoute[prev.gpsRoute.length - 1]; if (last && Math.abs(last[0] - point[0]) < 1e-7 && Math.abs(last[1] - point[1]) < 1e-7) return prev; return { ...prev, gpsRoute: [...prev.gpsRoute, point] }; }); setMonitorDisplayPersisted((prev) => ({ ...prev, showGps: true })); }, () => { stopGpsTracking(); message.warning(t('map.monitor.gpsDenied')); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
  };
  const selectMonitor = (kind: 'defect' | 'incident' | 'visitBase', id: string) => {
    const map = mapRef.current; let item: { lon: number; lat: number } | undefined;
    if (kind === 'defect') item = monitoring.defects.find((d) => d.id === id); else if (kind === 'incident') item = monitoring.incidents.find((i) => i.id === id); else item = monitoring.visitBases.find((b) => b.id === id);
    if (item && map) { const view = map.getView(); view.animate({ center: fromLonLat([item.lon, item.lat]), zoom: Math.max(view.getZoom() ?? 13, 14), duration: 300 }); const pixel = map.getPixelFromCoordinate(fromLonLat([item.lon, item.lat])); setMonitorPopup({ kind, id, pixel: pixel ? [pixel[0], pixel[1]] : undefined }); setIdentify(null); setSelectedFeatureId(null); }
  };
  const printIncident = (incident: (typeof monitoring.incidents)[number]) => { const win = window.open('', '_blank', 'width=900,height=720'); if (!win) { message.warning(t('map.monitor.printIncident')); return; } win.document.open(); win.document.write(buildIncidentReportHtml(incident, language as 'fa' | 'en')); win.document.close(); win.focus(); };
  const exportMobile = () => {
    try {
      const kmlLayers: KmlLayerInput[] = [];
      for (const layer of orgLayers.concat(externalLayers.map((e) => e.layer))) {
        if (layerPrefs[layer.id]?.visible === false) continue; if (externalIds.has(layer.id) && !externalPrefs.some((p) => p.layerId === layer.id)) continue;
        const layerFeatures = features.filter((f) => {
          if (f.properties.layerId !== layer.id || !f.geometry) return false;
          const featureArea = f.properties.areaId ? areaById.get(f.properties.areaId) : undefined;
          if (featureArea && areaLayerVisibility[`${featureArea.code}:${layer.code}`] === false) return false;
          return !(searchMode === 'filter' && searchResultIds && !searchResultIds.includes(f.id));
        }); if (layerFeatures.length === 0) continue;
        kmlLayers.push({ id: layer.id, title: layer.title, color: styleColor({ ...(layer.style ?? {}), ...(layerPrefs[layer.id]?.style ?? {}) }), features: layerFeatures.map((f) => ({ geometry: f.geometry, properties: { businessCode: f.properties.businessCode, state: f.properties.state, area: f.properties.areaTitle, layer: layer.title, ...(f.properties.attrs ?? {}) } })) });
      }
      if (drafts.length > 0) kmlLayers.push({ id: 'entry-drafts', title: t('map.entry.queue'), color: '#d97706', features: drafts.map((d) => ({ geometry: d.geometry, properties: { name: d.name, changeType: d.changeType, businessCode: d.name } })) });
      if (monitorDisplay.showDefects) kmlLayers.push({ id: 'defects', title: t('map.monitor.defects'), color: '#dc2626', features: visibleDefects.map((d) => ({ geometry: { type: 'Point', coordinates: [d.lon, d.lat] }, properties: { code: d.code, title: language === 'en' ? d.titleEn : d.title, severity: d.severity, status: d.status } })) });
      if (monitorDisplay.showIncidents) kmlLayers.push({ id: 'incidents', title: t('map.monitor.incidents'), color: '#b91c1c', features: monitoring.incidents.map((i) => ({ geometry: { type: 'Point', coordinates: [i.lon, i.lat] }, properties: { code: i.code, title: language === 'en' ? i.titleEn : i.title, severity: i.severity, status: i.status } })) });
      if (monitorDisplay.showVisitBases) kmlLayers.push({ id: 'visit-bases', title: t('map.monitor.visitBases'), color: '#0f766e', features: monitoring.visitBases.map((b) => ({ geometry: { type: 'Point', coordinates: [b.lon, b.lat] }, properties: { title: language === 'en' ? b.titleEn : b.title, progress: `${b.progress}%`, visits: `${b.completedVisits}/${b.plannedVisits}` } })) });
      if (monitorDisplay.showGps && monitoring.gpsRoute.length > 1) kmlLayers.push({ id: 'gps-route', title: t('map.monitor.gps'), color: '#2563eb', features: [{ geometry: { type: 'LineString', coordinates: monitoring.gpsRoute }, properties: { businessCode: 'GPS route' } }] });
      if (monitorDisplay.showVisitPolygon && monitoring.visitPolygon) kmlLayers.push({ id: 'visit-area', title: t('map.monitor.visitPolygon'), color: '#0f766e', features: [{ geometry: monitoring.visitPolygon, properties: { businessCode: 'Visit area' } }] });
      const map = mapRef.current; const view = map?.getView(); const center = view?.getCenter(); const lonLat = center ? toLonLat(center) : viewCenter; const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
      const bytes = buildMobileKmz(kmlLayers, { title: 'WebGIS mobile export', generatedAtUtc: new Date().toISOString(), view: { center: lonLat, zoom: view?.getZoom() ?? currentZoom }, basemap: basemapKey, layers: kmlLayers.map((l) => ({ id: l.id, title: l.title, count: l.features.length })), language });
      downloadBytes(bytes, `webgis-mobile-${stamp}.kmz`, 'application/vnd.google-earth.kmz'); message.success(t('map.monitor.exported'));
    } catch (error) { showApiError(error); }
  };

  // Basemap removal + print helpers.
  const removeSelectedBasemap = () => { if (!basemapKey || basemapKey === 'none') return; setHiddenBasemapKeys((prev) => prev.includes(basemapKey) ? prev : [...prev, basemapKey]); message.info(t('map.basemap.removed')); };
  const restoreBasemaps = () => { setHiddenBasemapKeys([]); message.success(t('map.basemap.restore')); };
  const preparePrint = async () => {
    const map = mapRef.current, group = basemapGroupRef.current; if (!map || printBusy) return; setPrintBusy(true);
    const publicGoogle = basemapKey.startsWith('public:google'); const omit = !printOptions.includeBasemap || publicGoogle || !selectedBasemap; const layerList = map.getLayers(); const detach = omit && group && layerList.getArray().includes(group); let omitted = false;
    try {
      if (detach) layerList.remove(group); let canvas: HTMLCanvasElement;
      try { canvas = await captureMapCanvas(map); } catch (error) { if (!detach && group) { layerList.remove(group); omitted = true; canvas = await captureMapCanvas(map); } else throw error; }
      const imageUrl = canvas.toDataURL('image/jpeg', 0.92);
      const legend = orgLayers.concat(externalLayers.map((e) => e.layer)).filter((l) => layerPrefs[l.id]?.visible !== false).map((l) => ({ title: l.title, color: styleColor({ ...(l.style ?? {}), ...(layerPrefs[l.id]?.style ?? {}) }) }));
      const title = printOptions.title.trim() || t('nav.map'); const subtitle = printOptions.subtitle.trim() || formatDateTime(new Date().toISOString(), language);
      const resolution = map.getView().getResolution() ?? 100; const scaleText = `1 : ${Math.max(1, Math.round(resolution * 96 / 0.0254)).toLocaleString(language === 'en' ? 'en-US' : 'fa-IR')}`;
      setPrintPreview({ imageUrl, layout: printOptions.layout, title, subtitle, generatedAt: formatDateTime(new Date().toISOString(), language), legend: printOptions.includeLegend ? legend : [], scaleText, attribution: selectedBasemap?.attribution ?? '', basemapOmitted: omitted || !!detach, language }); setPrintPreviewOpen(true); message.success(t('map.print.printPrepared'));
    } catch { message.error(t('map.print.basemapOmitted')); } finally { if (group && !layerList.getArray().includes(group)) layerList.insertAt(0, group); map.render(); setPrintBusy(false); }
  };
  const openPrintWindow = () => { if (!printPreview) return; const win = window.open('', '_blank', 'width=1100,height=850'); if (!win) { message.warning(t('common.print')); return; } win.document.open(); win.document.write(printSheetHtml(printPreview)); win.document.close(); win.focus(); window.setTimeout(() => { try { win.print(); } catch { /* ignore */ } }, 500); };
  const downloadMapPdf = () => {
    const map = mapRef.current; if (!map) return;
    void (async () => {
      try {
        const canvas = await captureMapCanvas(map); const jpeg = jpegBytesFromDataUrl(canvas.toDataURL('image/jpeg', 0.92)); const pdf = buildMapPdf({ jpeg, width: canvas.width, height: canvas.height }); downloadBytes(pdf, pdfFilename(), 'application/pdf'); message.success(t('map.print.downloadPdf'));
      } catch { message.error(t('map.print.basemapOmitted')); }
    })();
  };

  // ---- Render ---------------------------------------------------------------
  const fieldsFor = (layerId: string | null | undefined): { value: string; label: string }[] => {
    const layer = layerId ? layerById.get(layerId) : null;
    const schemaFields = layer ? typeById.get(layer.typeId)?.schema?.fields ?? [] : [];
    const result = schemaFields.map((f) => ({ value: f.key, label: `${f.title} — ${f.key}` }));
    if (result.length === 0) {
      const keys = new Set<string>();
      for (const l of layer ? [layer] : searchableLayers) for (const f of typeById.get(l.typeId)?.schema?.fields ?? []) keys.add(f.key);
      for (const k of ['businessCode', 'state', 'areaTitle', 'layerTitle', 'typeTitle', 'revision']) keys.add(k);
      for (const k of keys) result.push({ value: k, label: BUILTIN_LABELS[k] ? `${language === 'en' ? BUILTIN_LABELS[k].en : BUILTIN_LABELS[k].fa} — ${k}` : k });
    } else {
      for (const k of ['businessCode', 'state', 'areaTitle', 'revision']) result.push({ value: k, label: BUILTIN_LABELS[k] ? `${language === 'en' ? BUILTIN_LABELS[k].en : BUILTIN_LABELS[k].fa} — ${k}` : k });
    }
    return result;
  };
  const updateCondition = (id: string, patch: Partial<Condition>) => setConditions((prev) => prev.map((c) => c.id === id ? { ...c, ...patch } : c));
  const addCondition = () => setConditions((prev) => [...prev, { id: newId('cond'), layerId: searchableLayers[0]?.id ?? '', fieldKey: 'businessCode', operator: 'contains', value: '' }]);
  const lastCondition = conditions[conditions.length - 1];
  const lastUniqueValues = lastCondition?.layerId && lastCondition?.fieldKey ? uniqueFieldValues(features, lastCondition.layerId, lastCondition.fieldKey).slice(0, 16) : [];
  const searchResultFeatures = searchResultIds ? features.filter((f) => searchResultIds.includes(f.id)) : [];
  const centerCoordRows = coordinateRows(viewCenter[0], viewCenter[1]);
  const sourceX = Number(convertX); const sourceY = Number(convertY);
  const convertedWgs = convertToWgs84(convertFrom, sourceX, sourceY);
  let conversionOutput: string | null = null;
  if (convertedWgs) {
    const rows = coordinateRows(convertedWgs[0], convertedWgs[1]);
    const key = convertTo === 'utm39n' ? 'utm39n' : convertTo;
    const row = rows.find((r) => r.system === key);
    if (row) conversionOutput = `${row.x} , ${row.y}`;
  }
  const activeStyleLayer = styleLayerId ? layerById.get(styleLayerId) ?? null : null;
  const activeStylePref = styleLayerId ? layerPrefs[styleLayerId] ?? {} : {};
  const activeStyle: Required<LayerStyle> = styleWithDefaults({ ...(activeStyleLayer?.style ?? {}), ...(activeStylePref.style ?? {}) });
  const updateActiveStyle = (patch: Partial<LayerStyle>) => {
    if (!styleLayerId) return;
    updateLayerPref(styleLayerId, { style: { ...(activeStylePref.style ?? {}), ...patch } });
  };
  const handleActiveMarkerFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.type !== 'image/png') { message.warning(t('map.style.pngOnly')); return; }
    if (file.size > 512 * 1024) { message.warning(t('map.style.pngSizeLimit')); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result.startsWith('data:image/png;base64,')) { message.warning(t('map.style.pngInvalid')); return; }
      const image = new window.Image();
      image.onload = () => {
        if (image.width > 1024 || image.height > 1024) { message.warning(t('map.style.pngDimensionsLimit')); return; }
        updateActiveStyle({ markerImage: result });
      };
      image.onerror = () => message.warning(t('map.style.pngInvalid'));
      image.src = result;
    };
    reader.onerror = () => message.error(t('map.style.pngInvalid'));
    reader.readAsDataURL(file);
  };
  const applyStyleToLayer = async () => {
    if (!activeStyleLayer || savingLayerStyle) return;
    setSavingLayerStyle(true);
    try {
      await api(`/api/v1/admin/layers/${activeStyleLayer.id}/style`, { method: 'PUT', body: { ...activeStyle } });
      await queryClient.invalidateQueries({ queryKey: ['catalog'] });
      message.success(t('map.style.savedGlobally'));
    } catch (error) { showApiError(error); } finally { setSavingLayerStyle(false); }
  };
  const styleFieldOptions = fieldsFor(styleLayerId);
  const thematicFieldOptions = fieldsFor(thematicState.layerId);
  const identifyFeature = identify ? features.find((f) => f.id === identify.featureId) ?? null : null;
  const identifyLayer = identifyFeature ? layerById.get(identifyFeature.properties.layerId) : undefined;
  const identifyType = identifyFeature ? typeById.get(identifyFeature.properties.typeId) : undefined;
  const popupDefect = monitorPopup?.kind === 'defect' ? monitoring.defects.find((d) => d.id === monitorPopup.id) : undefined;
  const popupIncident = monitorPopup?.kind === 'incident' ? monitoring.incidents.find((i) => i.id === monitorPopup.id) : undefined;
  const popupBase = monitorPopup?.kind === 'visitBase' ? monitoring.visitBases.find((b) => b.id === monitorPopup.id) : undefined;
  const mapCommandRef = useRef<(command: MapCommand) => void>(() => {});
  mapCommandRef.current = (command) => {
    switch (command.type) {
      case 'open-panel': setPanel((prev) => prev === command.panel ? null : command.panel); break;
      case 'open-bottom': setBottomTab(command.tab); if (command.tab === 'entry') setEntryTool('Point'); break;
      case 'close-overlays': setPanel(null); break;
      case 'set-measure': clearTempGraphics(); setMeasureMode(command.mode); break;
      case 'set-identify': {
        const next = command.enabled ?? (command.toggle ? !identifyMode : identifyMode);
        setIdentifyMode(next); if (!next) setIdentify(null); break;
      }
      case 'update-layer-pref': updateLayerPref(command.layerId, command.patch); break;
      case 'clear-temp': clearTempGraphics(); break;
      case 'history': goHistory(command.dir); break;
      case 'zoom': { const v = mapRef.current?.getView(); if (v) v.animate({ zoom: clampZoom((v.getZoom() ?? 12) + command.dir), duration: 180 }); break; }
      case 'home': if (!fitAllFeatures()) mapRef.current?.getView().animate({ center: fromLonLat(DEFAULT_VIEW.center), zoom: DEFAULT_VIEW.zoom, rotation: 0, duration: 300 }); break;
      case 'rect-zoom': setRectZoomActive((prev) => command.active ?? !prev); break;
      case 'fly-to-feature': setSelectedFeatureId(command.featureId); fitFeatureIds([command.featureId], 17, 300); break;
      case 'show-layer': updateLayerPref(command.layerId, { visible: command.visible ?? true }); break;
      case 'draw-track': {
        clearTempGraphics();
        const source = tempSourceRef.current; if (!source || command.points.length === 0) break;
        const coords = command.points.map((p) => fromLonLat([p.lon, p.lat]));
        if (coords.length > 1) source.addFeature(new Feature({ geometry: new LineString(coords), trackLine: true }));
        coords.forEach((coord, index) => { const point = new Feature({ geometry: new Point(coord), trackPoint: true, label: command.points[index]?.time ?? String(index + 1) }); point.setId(`track-${index}`); source.addFeature(point); });
        const bounds = coords.reduce((acc, coord) => extendExtent(acc, [coord[0], coord[1], coord[0], coord[1]]), [Infinity, Infinity, -Infinity, -Infinity]);
        if (Number.isFinite(bounds[0])) mapRef.current?.getView().fit(bounds, { padding: [80, 80, 80, 80], maxZoom: 17, duration: 320 });
        break;
      }
      default: break;
    }
  };
  useEffect(() => onMapCommand((command) => { mapCommandRef.current(command); }), []);
  const panelTitle: Record<PanelKey, string> = {
    layers: t('map.panelLayers'), basemap: t('map.basemap.title'), search: t('map.panelSearch'), style: t('map.panelStyle'), thematic: t('map.panelThematic'),
    profiles: t('map.panelProfiles'), external: t('map.panelExternal'), coords: t('map.panelCoords'), print: t('map.panelPrint'),
  };
  const isLayerVisibleInArea = (layer: LayerDef, area: AreaInfo) => layerPrefs[layer.id]?.visible !== false && areaLayerVisibility[`${area.code}:${layer.code}`] !== false;
  const isLayerVisibleAnywhere = (layer: LayerDef) => {
    const relevantAreas = areas.filter((area) => features.some((f) => f.properties.areaId === area.id && f.properties.layerId === layer.id));
    if (relevantAreas.length > 0) return relevantAreas.some((area) => isLayerVisibleInArea(layer, area));
    return layerPrefs[layer.id]?.visible !== false;
  };
  const areaGroups = areas.map((area) => ({
    area,
    layers: orgLayers.map((layer) => ({ layer, count: features.filter((f) => f.properties.areaId === area.id && f.properties.layerId === layer.id).length }))
      .filter((entry) => entry.count > 0 || features.length === 0),
  })).filter((group) => group.layers.length > 0);
  const buildAreaLayerTree = (entries: { layer: LayerDef; count: number }[]): LayerTreeNode[] => {
    const folders = new Map<string, LayerTreeFolder>();
    const roots: LayerTreeNode[] = [];
    const folderFor = (group: LayerGroupDef) => {
      let folder = folders.get(group.id);
      if (!folder) {
        folder = { kind: 'group', key: `group:${group.id}`, group, children: [], count: 0 };
        folders.set(group.id, folder);
      }
      return folder;
    };
    for (const entry of entries) {
      const leaf: LayerTreeLeaf = { kind: 'layer', key: `layer:${entry.layer.id}`, layer: entry.layer, count: entry.count };
      const group = entry.layer.groupId ? layerGroupById.get(entry.layer.groupId) : undefined;
      if (group) folderFor(group).children.push(leaf);
      else roots.push(leaf);
    }
    const attached = new Set<string>();
    const attachFolder = (folder: LayerTreeFolder): void => {
      if (attached.has(folder.group.id)) return;
      attached.add(folder.group.id);
      const parentGroup = folder.group.parentGroupId ? layerGroupById.get(folder.group.parentGroupId) : undefined;
      if (parentGroup) {
        const parent = folderFor(parentGroup);
        parent.children.push(folder);
        attachFolder(parent);
      } else {
        roots.push(folder);
      }
    };
    for (const folder of [...folders.values()]) attachFolder(folder);
    const withCounts = (node: LayerTreeNode): LayerTreeNode => {
      if (node.kind === 'layer') return node;
      node.children = node.children.map(withCounts);
      node.count = node.children.reduce((sum, child) => sum + child.count, 0);
      return node;
    };
    // Keep the operator's order inside every area: substation equipment first, then line equipment, then other folders.
    const folderRank = (group: LayerGroupDef) => group.code === 'substation-equipment' ? 0 : group.code === 'line-equipment' ? 1 : 100 + group.sortOrder;
    const nodeRank = (node: LayerTreeNode) => node.kind === 'group' ? folderRank(node.group) : 10000 + node.layer.sortOrder;
    const sortTree = (items: LayerTreeNode[]): LayerTreeNode[] => items.map(withCounts).sort((a, b) => nodeRank(a) - nodeRank(b))
      .map((node) => node.kind === 'group' ? { ...node, children: sortTree(node.children) } : node);
    return sortTree(roots);
  };
  const visibleLayerCount = orgLayers.filter(isLayerVisibleAnywhere).length;
  const displayCount = (value: number) => language === 'en' ? value.toLocaleString('en-US') : value.toLocaleString('fa-IR');
  const legendLayers = [
    ...orgLayers.filter(isLayerVisibleAnywhere),
    ...externalLayers.map((entry) => entry.layer).filter((layer) => layerPrefs[layer.id]?.visible !== false),
  ];
  const toggleAreaVisibility = (area: AreaInfo, groupLayers: LayerDef[], checked: boolean) => {
    setAreaLayerVisibility((prev) => { const next = { ...prev }; for (const layer of groupLayers) next[`${area.code}:${layer.code}`] = checked; return next; });
    if (checked) setLayerPrefs((prev) => { const next = { ...prev }; for (const layer of groupLayers) if (next[layer.id]?.visible === false) next[layer.id] = { ...next[layer.id], visible: true }; return next; });
  };
  const toggleAreaLayerVisibility = (area: AreaInfo, layer: LayerDef, checked: boolean) => {
    setAreaLayerVisibility((prev) => ({ ...prev, [`${area.code}:${layer.code}`]: checked }));
    if (checked && layerPrefs[layer.id]?.visible === false) updateLayerPref(layer.id, { visible: true });
  };
  const setAllOrgLayersVisible = (visible: boolean) => {
    setAreaLayerVisibility((prev) => {
      const next = { ...prev };
      for (const area of areas) for (const layer of orgLayers) next[`${area.code}:${layer.code}`] = visible;
      return next;
    });
    setLayerPrefs((prev) => {
      const next = { ...prev };
      for (const layer of orgLayers) next[layer.id] = { ...(next[layer.id] ?? {}), visible };
      return next;
    });
  };
  const choosePanel = (key: PanelKey) => setPanel((prev) => prev === key ? null : key);
  const toggleBottom = (tab: Exclude<BottomTab, null>) => setBottomTab((prev) => prev === tab ? null : tab);
  const tableLayers = [...orgLayers, ...externalLayers.map((entry) => entry.layer)];
  const openLayerTable = (layerId: string) => {
    setTableLayerId(layerId);
    setBottomTab('table');
    setPanel(null);
  };
  const chooseEntryTool = (tool: EntryTool) => {
    if (scaleLockedNow && tool !== 'select') { message.warning(t('map.entry.locked', { min: scaleLock.minZoom, max: scaleLock.maxZoom })); return; }
    setMeasureMode(null); setRectZoomActive(false); setEntryTool(tool);
  };
  const renderLayerTreeNodes = (area: AreaInfo, nodes: LayerTreeNode[]): React.ReactNode => nodes.map((node) => {
    if (node.kind === 'layer') {
      const { layer, count } = node;
      const leafKey = `${area.id}:${layer.id}`;
      const isExpanded = expandedLayerKeys[leafKey] === true;
      const visible = isLayerVisibleInArea(layer, area);
      const color = styleColor({ ...(layer.style ?? {}), ...(layerPrefs[layer.id]?.style ?? {}) });
      const opacity = layerPrefs[layer.id]?.opacity ?? 1;
      const isTarget = targetLayerId === layer.id;
      const toggleExpanded = () => setExpandedLayerKeys((prev) => ({ ...prev, [leafKey]: !prev[leafKey] }));
      return (
        <div key={node.key} className={`layer-leaf${visible ? '' : ' is-off'}${isExpanded ? ' is-expanded' : ''}`}>
          <div className="layer-leaf-row">
            <Checkbox checked={visible} onChange={(e) => toggleAreaLayerVisibility(area, layer, e.target.checked)} aria-label={`${t('map.layers.toggle')} ${layer.title} ${area.title}`} />
            <span className={`legend-swatch legend-${layer.geometryKind.toLowerCase()} layer-leaf-swatch`} style={{ color, background: layer.geometryKind === 'Point' ? color : undefined, borderColor: color }} />
            <button type="button" className="layer-leaf-title" aria-expanded={isExpanded} onClick={toggleExpanded}>{layer.title}</button>
            {isTarget ? <span role="img" aria-label={t('map.layers.target')} title={t('map.layers.target')} className="layer-leaf-target"><AimOutlined /></span> : null}
            <span className="layer-leaf-count">{displayCount(count)}</span>
            <Tooltip title={t('map.attributeTable.title')}>
              <Button type="text" size="small" className="layer-table-trigger" icon={<TableOutlined />} aria-label={`${t('map.attributeTable.title')} - ${layer.title}`} onClick={() => openLayerTable(layer.id)} />
            </Tooltip>
            <button type="button" className="layer-leaf-chevron" aria-expanded={isExpanded} aria-label={isExpanded ? t('map.layers.collapse') : t('map.layers.expand')} onClick={toggleExpanded}>
              <RightOutlined className={isExpanded ? 'open' : ''} />
            </button>
          </div>
          {isExpanded ? (
            <div className="layer-leaf-detail">
              <div className="layer-opacity-line">
                <span>{t('map.layers.opacity')}</span>
                <Slider min={0.1} max={1} step={0.05} value={opacity} onChange={(v) => updateLayerPref(layer.id, { opacity: v })} aria-label={t('map.layers.opacity') + ' ' + layer.title} />
                <strong>{Math.round(opacity * 100)}%</strong>
              </div>
              <div className="layer-card-actions">
                <Button size="small" icon={<BgColorsOutlined />} onClick={() => { setStyleLayerId(layer.id); setPanel('style'); }}>{t('map.layers.symbology')}</Button>
                <Button size="small" type={isTarget ? 'primary' : 'default'} icon={<AimOutlined />} onClick={() => setTargetLayerId(layer.id)}>{isTarget ? t('map.layers.target') : t('map.layers.setTarget')}</Button>
              </div>
            </div>
          ) : null}
        </div>
      );
    }
    const groupKey = `${area.id}:${node.group.id}`;
    const collapsed = collapsedGroupKeys[groupKey] === true;
    return (
      <div key={node.key} className={`layer-folder${collapsed ? ' is-collapsed' : ''}`}>
        <button type="button" className="layer-folder-head" aria-expanded={!collapsed} onClick={() => setCollapsedGroupKeys((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))}>
          <RightOutlined className={collapsed ? '' : 'open'} />
          {collapsed ? <FolderOutlined /> : <FolderOpenOutlined />}
          <span className="layer-folder-title">{node.group.title}</span>
          <span className="layer-folder-count">{displayCount(node.count)}</span>
        </button>
        {!collapsed ? <div className="layer-folder-body">{renderLayerTreeNodes(area, node.children)}</div> : null}
      </div>
    );
  });

  return (
    <div className={`map-page client-map-page${embedded ? ' embedded' : ''}`}>
      <div className="client-map-layout">
        <div className="map-main-column">
          <div className="map-stage">
            <div className="client-map" ref={mapElRef} aria-label={t('map.title')} />
            <div className="map-tooltip" ref={tooltipRef} role="tooltip" />
            {basemapError ? <Alert className="map-floating-alert" type="warning" showIcon title={t('map.basemap.title')} description={language === 'en' ? 'Some basemap tiles could not be loaded.' : 'برخی کاشی‌های نقشه پایه بارگذاری نشدند.'} /> : null}

            {embedded ? (
              <div className="map-ref-toolbar" role="toolbar" aria-label="نوار ابزار نقشه">
                <Tooltip title="پروفایل‌های نقشه"><Button type="text" icon={<SaveOutlined />} aria-label="پروفایل‌های نقشه" onClick={() => choosePanel('profiles')} /></Tooltip>
                <Tooltip title="نقشه‌های پایه"><Button type="text" icon={<GlobalOutlined />} aria-label="نقشه‌های پایه" onClick={() => choosePanel('basemap')} /></Tooltip>
                <span className="ref-toolbar-sep" />
                <Tooltip title={identifyMode ? 'اطلاعات عارضه روشن است؛ برای خاموش‌کردن کلیک کنید' : 'اطلاعات عارضه؛ برای مشاهده پاپ‌اپ با کلیک روی عارضه روشن کنید'}><Button type={identifyMode ? 'primary' : 'text'} icon={<InfoCircleOutlined />} aria-label="اطلاعات عارضه" aria-pressed={identifyMode} onClick={() => { if (identifyMode) setIdentify(null); setIdentifyMode((value) => !value); }} /></Tooltip>
                <Tooltip title={t('map.nav.clearTemp')}><Button type="text" icon={<ClearOutlined />} aria-label={t('map.nav.clearTemp')} onClick={clearTempGraphics} /></Tooltip>
                <span className="ref-toolbar-sep" />
                <Tooltip title={t('map.nav.prevView')}><Button type="text" icon={<UndoOutlined />} aria-label={t('map.nav.prevView')} disabled={history.index <= 0} onClick={() => goHistory(-1)} /></Tooltip>
                <Tooltip title={t('map.nav.nextView')}><Button type="text" icon={<RedoOutlined />} aria-label={t('map.nav.nextView')} disabled={history.index >= history.items.length - 1} onClick={() => goHistory(1)} /></Tooltip>
                <span className="ref-toolbar-sep" />
                <Tooltip title={t('map.nav.zoomOut')}><Button type="text" icon={<ZoomOutOutlined />} aria-label={t('map.nav.zoomOut')} onClick={() => { const v = mapRef.current?.getView(); if (v) v.animate({ zoom: clampZoom((v.getZoom() ?? 12) - 1), duration: 180 }); }} /></Tooltip>
                <Tooltip title={t('map.nav.home')}><Button type="text" icon={<HomeOutlined />} aria-label={t('map.nav.home')} onClick={() => { if (!fitAllFeatures()) mapRef.current?.getView().animate({ center: fromLonLat(DEFAULT_VIEW.center), zoom: DEFAULT_VIEW.zoom, rotation: 0, duration: 300 }); }} /></Tooltip>
                <Tooltip title={t('map.nav.zoomIn')}><Button type="text" icon={<ZoomInOutlined />} aria-label={t('map.nav.zoomIn')} onClick={() => { const v = mapRef.current?.getView(); if (v) v.animate({ zoom: clampZoom((v.getZoom() ?? 12) + 1), duration: 180 }); }} /></Tooltip>
                <Tooltip title={t('map.nav.rectZoom')}><Button type={rectZoomActive ? 'primary' : 'text'} icon={<BorderOutlined />} aria-label={t('map.nav.rectZoom')} onClick={() => { setMeasureMode(null); setRectZoomActive((v) => !v); }} /></Tooltip>
                <span className="ref-toolbar-sep" />
                <Tooltip title="درج مکانی: نقطه، خط، چندضلعی، مستطیل، دایره و ویرایش پیش‌نویس‌ها">
                  <Button type={bottomTab === 'entry' ? 'primary' : 'text'} className="map-ref-entry-btn" icon={<NodeIndexOutlined />} aria-label="درج مکانی" aria-pressed={bottomTab === 'entry'} onClick={() => { setPanel(null); setMeasureMode(null); setBottomTab((prev) => prev === 'entry' ? null : 'entry'); setEntryTool('Point'); }}>درج مکانی</Button>
                </Tooltip>
              </div>
            ) : null}
            <div className="map-tool-rail map-panel-rail" role="toolbar" aria-label={t('map.title')}>
              {([
                ['layers', <AppstoreOutlined key="i" />, t('map.panelLayers')],
                ['basemap', <GlobalOutlined key="i" />, t('map.basemap.title')],
                ['search', <SearchOutlined key="i" />, t('map.panelSearch')],
                ['style', <BgColorsOutlined key="i" />, t('map.panelStyle')],
                ['thematic', <ThunderboltOutlined key="i" />, t('map.panelThematic')],
                ['profiles', <SaveOutlined key="i" />, t('map.panelProfiles')],
                ['external', <FolderOpenOutlined key="i" />, t('map.panelExternal')],
                ['coords', <CompassOutlined key="i" />, t('map.panelCoords')],
                ['print', <PrinterOutlined key="i" />, t('map.panelPrint')],
              ] as [PanelKey, React.ReactNode, string][]).map(([key, icon, label]) => (
                <Tooltip key={key} title={label} placement={language === 'en' ? 'right' : 'left'}>
                  <Button className="rail-btn" type={panel === key ? 'primary' : 'text'} icon={icon} aria-label={label} aria-pressed={panel === key} onClick={() => choosePanel(key)} />
                </Tooltip>
              ))}
              <span className="rail-sep" />
              <Tooltip title={t('map.panelEntry')} placement={language === 'en' ? 'right' : 'left'}>
                <Button className="rail-btn" type={bottomTab === 'entry' ? 'primary' : 'text'} icon={<NodeIndexOutlined />} aria-label={t('map.panelEntry')} aria-pressed={bottomTab === 'entry'} onClick={() => { toggleBottom('entry'); setEntryTool('select'); }} />
              </Tooltip>
            </div>

            <div className="map-tool-rail map-zoom-rail" role="toolbar" aria-label={t('map.title')}>
              <Tooltip title={t('map.nav.identify')} placement={language === 'en' ? 'right' : 'left'}>
                <Button
                  className="rail-btn" type={identifyMode ? 'primary' : 'text'} icon={<InfoCircleOutlined />}
                  aria-label={t('map.nav.identify')} aria-pressed={identifyMode}
                  onClick={() => { if (identifyMode) setIdentify(null); setIdentifyMode((v) => !v); }}
                />
              </Tooltip>
              <Tooltip title={t('map.nav.zoomIn')} placement={language === 'en' ? 'right' : 'left'}><Button className="rail-btn" icon={<ZoomInOutlined />} aria-label={t('map.nav.zoomIn')} onClick={() => { const v = mapRef.current?.getView(); if (v) v.animate({ zoom: clampZoom((v.getZoom() ?? 12) + 1), duration: 180 }); }} /></Tooltip>
              <Tooltip title={t('map.nav.zoomOut')} placement={language === 'en' ? 'right' : 'left'}><Button className="rail-btn" icon={<ZoomOutOutlined />} aria-label={t('map.nav.zoomOut')} onClick={() => { const v = mapRef.current?.getView(); if (v) v.animate({ zoom: clampZoom((v.getZoom() ?? 12) - 1), duration: 180 }); }} /></Tooltip>
              <Tooltip title={t('map.nav.prevView')} placement={language === 'en' ? 'right' : 'left'}><Button className="rail-btn" icon={<UndoOutlined />} aria-label={t('map.nav.prevView')} disabled={history.index <= 0} onClick={() => goHistory(-1)} /></Tooltip>
              <Tooltip title={t('map.nav.nextView')} placement={language === 'en' ? 'right' : 'left'}><Button className="rail-btn" icon={<RedoOutlined />} aria-label={t('map.nav.nextView')} disabled={history.index >= history.items.length - 1} onClick={() => goHistory(1)} /></Tooltip>
              <Tooltip title={t('map.nav.rectZoom')} placement={language === 'en' ? 'right' : 'left'}><Button className="rail-btn" type={rectZoomActive ? 'primary' : 'text'} icon={<BorderOutlined />} aria-label={t('map.nav.rectZoom')} aria-pressed={rectZoomActive} onClick={() => { setMeasureMode(null); setRectZoomActive((v) => !v); }} /></Tooltip>
              <Tooltip title={t('map.nav.home')} placement={language === 'en' ? 'right' : 'left'}><Button className="rail-btn" icon={<HomeOutlined />} aria-label={t('map.nav.home')} onClick={() => { if (!fitAllFeatures()) mapRef.current?.getView().animate({ center: fromLonLat(DEFAULT_VIEW.center), zoom: DEFAULT_VIEW.zoom, rotation: 0, duration: 300 }); }} /></Tooltip>
              <Tooltip title={t('map.nav.overview')} placement={language === 'en' ? 'right' : 'left'}><Button className="rail-btn" type={overviewOpen ? 'primary' : 'text'} icon={<GlobalOutlined />} aria-label={t('map.nav.overview')} aria-pressed={overviewOpen} onClick={() => setOverviewOpen((v) => !v)} /></Tooltip>
              <Tooltip title={t('map.nav.clearTemp')} placement={language === 'en' ? 'right' : 'left'}><Button className="rail-btn" icon={<ClearOutlined />} aria-label={t('map.nav.clearTemp')} onClick={clearTempGraphics} /></Tooltip>
            </div>

            <div className="map-live-coords" aria-label={t('map.coords.live')}>
              <span className="live-dot" />
              {liveCoords ? (
                <>
                  <span dir="ltr">{liveCoords[1].toFixed(5)}° , {liveCoords[0].toFixed(5)}°</span>
                  <button type="button" onClick={() => { setConvertFrom('wgs84'); setConvertX(liveCoords[0].toFixed(6)); setConvertY(liveCoords[1].toFixed(6)); choosePanel('coords'); }}>{t('map.panelCoords')}</button>
                </>
              ) : <span>{t('map.identifyHint')}</span>}
              {measureText ? <Tag className="live-measure" color="gold">{measureText}</Tag> : null}
            </div>

            {selectedBasemap ? <div className="basemap-attribution">{selectedBasemap.attribution}</div> : null}

            {identify && identifyFeature && identifyLayer ? (
              <div className="map-popup identify-popup" role="dialog" aria-label={t('map.popup.title')} style={{ left: Math.min(identify.pixel[0] + 14, 760), top: Math.min(identify.pixel[1] + 14, 380) }}>
                <div className="popup-head">
                  <span className="popup-symbol" style={{ background: styleColor({ ...(identifyLayer.style ?? {}), ...(layerPrefs[identifyLayer.id]?.style ?? {}) }) }} />
                  <div><strong dir="ltr">{identifyFeature.properties.businessCode}</strong><small>{identifyLayer.title}</small></div>
                  <Button type="text" size="small" icon={<CloseOutlined />} aria-label={t('common.close')} onClick={() => { setIdentify(null); setSelectedFeatureId(null); }} />
                </div>
                <div className="popup-body">
                  <div className="popup-meta"><Tag>{identifyType?.title ?? identifyFeature.properties.typeCode}</Tag><Tag color="green">{identifyFeature.properties.state}</Tag>{identifyFeature.properties.areaTitle ? <Tag>{identifyFeature.properties.areaTitle}</Tag> : null}</div>
                  {(identifyType?.schema?.fields ?? []).slice(0, 6).map((field) => {
                    const raw = identifyFeature.properties.attrs?.[field.key];
                    if (raw === null || raw === undefined || raw === '') return null;
                    const display = field.enumValues?.find((v) => v.code === raw)?.title ?? (typeof raw === 'boolean' ? (raw ? t('common.yes') : t('common.no')) : String(raw));
                    return <div className="popup-row" key={field.key}><span>{field.title}</span><strong>{display}{field.unit ? ` ${field.unit}` : ''}</strong></div>;
                  })}
                  {Object.entries(identifyFeature.properties.attrs ?? {}).filter(([k]) => !(identifyType?.schema?.fields ?? []).some((f) => f.key === k)).slice(0, 3).map(([k, v]) => (
                    <div className="popup-row" key={k}><span>{k}</span><strong>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</strong></div>
                  ))}
                </div>
                <div className="popup-actions">
                  <Button size="small" icon={<FolderOpenOutlined />} onClick={() => setAssetFileOpen(true)}>پرونده تجهیز</Button>
                  <Button size="small" icon={<AimOutlined />} onClick={() => { fitFeatureIds([identifyFeature.id], 17, 300); }}>{t('map.popup.zoom')}</Button>
                  <Button size="small" type="primary" icon={<FileTextOutlined />} onClick={() => setDetailOpen(true)}>{t('map.popup.more')}</Button>
                </div>
              </div>
            ) : null}
            <AssetFileModal open={assetFileOpen && !!identifyFeature} onClose={() => setAssetFileOpen(false)} feature={identifyFeature} layer={identifyLayer} type={identifyType} />

            {monitorPopup && (popupDefect || popupIncident || popupBase) ? (
              <div className="map-popup monitor-popup" role="dialog" aria-label={t('map.monitor.defectDetails')} style={{ left: Math.min((monitorPopup.pixel?.[0] ?? 260) + 14, 760), top: Math.min((monitorPopup.pixel?.[1] ?? 160) + 14, 360) }}>
                <div className="popup-head">
                  <span className="popup-symbol" style={{ background: popupIncident ? '#b91c1c' : popupDefect ? '#dc2626' : '#0f766e' }} />
                  <div>
                    <strong dir="ltr">{popupIncident?.code ?? popupDefect?.code ?? popupBase?.id}</strong>
                    <small>{popupIncident ? t('map.monitor.incidentDetails') : popupDefect ? t('map.monitor.defectDetails') : t('map.monitor.baseDetails')}</small>
                  </div>
                  <Button type="text" size="small" icon={<CloseOutlined />} aria-label={t('common.close')} onClick={() => setMonitorPopup(null)} />
                </div>
                {popupDefect ? <div className="popup-body">
                  <h4>{language === 'en' ? popupDefect.titleEn : popupDefect.title}</h4>
                  <div className="popup-meta"><Tag color={popupDefect.severity === 'critical' ? 'red' : popupDefect.severity === 'major' ? 'orange' : 'blue'}>{t(`map.monitor.${popupDefect.severity}`)}</Tag><Tag>{t(`map.monitor.${popupDefect.status}`)}</Tag><Tag>{popupDefect.area}</Tag></div>
                  <p>{language === 'en' ? popupDefect.descriptionEn : popupDefect.description}</p>
                  <div className="popup-row"><span>{t('map.monitor.coords')}</span><strong dir="ltr">{popupDefect.lat.toFixed(5)}, {popupDefect.lon.toFixed(5)}</strong></div>
                  <div className="popup-row"><span>{t('map.monitor.reported')}</span><strong>{formatDateTime(popupDefect.reportedAtUtc, language)}</strong></div>
                </div> : null}
                {popupIncident ? <div className="popup-body">
                  <h4>{language === 'en' ? popupIncident.titleEn : popupIncident.title}</h4>
                  <div className="popup-meta"><Tag color={popupIncident.severity === 'critical' ? 'red' : 'orange'}>{t(`map.monitor.${popupIncident.severity}`)}</Tag><Tag>{t(`map.monitor.${popupIncident.status}`)}</Tag><Tag>{popupIncident.type}</Tag></div>
                  <p>{language === 'en' ? popupIncident.descriptionEn : popupIncident.description}</p>
                  <div className="popup-row"><span>{t('map.monitor.actions')}</span><strong>{language === 'en' ? popupIncident.actionsEn : popupIncident.actions}</strong></div>
                  <div className="popup-actions"><Button size="small" type="primary" icon={<PrinterOutlined />} onClick={() => printIncident(popupIncident)}>{t('map.monitor.printIncident')}</Button></div>
                </div> : null}
                {popupBase ? <div className="popup-body">
                  <h4>{language === 'en' ? popupBase.titleEn : popupBase.title}</h4>
                  <div className="popup-row"><span>{t('map.monitor.progress')}</span><strong>{popupBase.progress}%</strong></div>
                  <div className="progress-track"><span style={{ width: `${popupBase.progress}%` }} /></div>
                  <div className="popup-row"><span>{t('map.monitor.visits')}</span><strong>{popupBase.completedVisits} / {popupBase.plannedVisits}</strong></div>
                  <div className="popup-row"><span>{t('map.monitor.team')}</span><strong>{popupBase.team}</strong></div>
                </div> : null}
              </div>
            ) : null}

            {measureMode ? <div className="map-mode-banner"><ColumnWidthOutlined /> {t('map.measure.title')} · {measureMode === 'location' ? t('map.measure.location') : measureMode === 'distance' ? t('map.measure.distance') : t('map.measure.area')} — {t('map.measure.clickHint')}</div> : null}

            {catalogQuery.isLoading || featuresQuery.isLoading ? <div className="map-loading"><Spin /><span>{t('common.loading')}</span></div> : null}
            {catalogQuery.isError && !catalog ? (
              <div className="map-fatal"><Result status="warning" title={t('map.loadError')} subTitle={apiErrorMessage(catalogQuery.error, t('sessionErrorSub'))} extra={<Button type="primary" icon={<ReloadOutlined />} onClick={() => { void catalogQuery.refetch(); }}>{t('common.retry')}</Button>} /></div>
            ) : null}
          </div>

          {bottomTab ? (
            <section className={`map-bottom-dock bottom-dock--${bottomTab}`} aria-label={bottomTab === 'entry' ? t('map.entry.title') : bottomTab === 'monitor' ? t('map.monitor.title') : bottomTab === 'table' ? t('map.attributeTable.title') : t('map.search.results')}>
              <div className="dock-head">
                <div className="dock-tabs">
                  <button type="button" className={bottomTab === 'entry' ? 'active' : ''} onClick={() => setBottomTab('entry')}><NodeIndexOutlined /> {t('map.entry.title')}</button>
                  <button type="button" className={bottomTab === 'results' ? 'active' : ''} onClick={() => setBottomTab('results')}><TableOutlined /> {t('map.search.results')} {searchResultIds ? <span className="dock-count">{searchResultFeatures.length}</span> : null}</button>
                  {tableLayerId ? <button type="button" className={bottomTab === 'table' ? 'active' : ''} onClick={() => setBottomTab('table')}><TableOutlined /> {t('map.attributeTable.title')}</button> : null}
                </div>
                <Button type="text" size="small" icon={<CloseOutlined />} aria-label={t('common.close')} onClick={() => { setBottomTab(null); setMonitorTool(null); setEntryTool('select'); }} />
              </div>

              {bottomTab === 'entry' ? (
                <div className="dock-body entry-dock">
                  <div className="dock-toolbar">
                    <div className="dock-group">
                      <span className="dock-label">{t('map.entry.select')}</span>
                      {([
                        ['select', <NodeIndexOutlined key="i" />, t('map.entry.select')], ['Point', <PushpinOutlined key="i" />, t('map.entry.point')], ['LineString', <MinusOutlined key="i" />, t('map.entry.line')],
                        ['Polygon', <BorderOutlined key="i" />, t('map.entry.polygon')], ['Rectangle', <BorderOutlined key="i" />, t('map.entry.rectangle')], ['Circle', <CompassOutlined key="i" />, t('map.entry.circle')],
                        ['PointOnLine', <AimOutlined key="i" />, t('map.entry.pointOnLine')],
                      ] as [EntryTool, React.ReactNode, string][]).map(([tool, icon, label]) => (
                        <Button key={tool} size="small" icon={icon} type={entryTool === tool ? 'primary' : 'default'} disabled={scaleLockedNow && tool !== 'select'} onClick={() => chooseEntryTool(tool)} aria-pressed={entryTool === tool} aria-label={label}>{label}</Button>
                      ))}
                    </div>
                    <div className="dock-group">
                      <span className="dock-label">{t('map.entry.ortho')}</span>
                      <Segmented size="small" value={orthoMode} onChange={(v) => setOrthoMode(v as any)} options={[{ value: 'free', label: t('map.entry.orthoFree') }, { value: 'horizontal', label: t('map.entry.horizontal') }, { value: 'vertical', label: t('map.entry.vertical') }]} />
                      <Checkbox checked={snapEnabled} onChange={(e) => setSnapEnabled(e.target.checked)}>{t('map.entry.snap')}</Checkbox>
                      <Checkbox checked={scaleLock.enabled} onChange={(e) => setScaleLock((p) => ({ ...p, enabled: e.target.checked }))}>{t('map.entry.scaleLock')}</Checkbox>
                      {scaleLock.enabled ? <>
                        <InputNumber size="small" min={2} max={22} value={scaleLock.minZoom} aria-label={t('map.entry.minZoom')} onChange={(v) => setScaleLock((p) => ({ ...p, minZoom: Number(v ?? 2) }))} />
                        <span className="dock-sep">–</span>
                        <InputNumber size="small" min={2} max={22} value={scaleLock.maxZoom} aria-label={t('map.entry.maxZoom')} onChange={(v) => setScaleLock((p) => ({ ...p, maxZoom: Number(v ?? 22) }))} />
                      </> : null}
                    </div>
                  </div>
                  {scaleLockedNow ? <Alert className="dock-alert" type="warning" showIcon title={t('map.entry.locked', { min: scaleLock.minZoom, max: scaleLock.maxZoom })} /> : null}
                  <div className="dock-toolbar entry-edit-row">
                    <Button size="small" icon={<UndoOutlined />} disabled={draftHistory.past.length === 0} onClick={undoDrafts}>{t('map.entry.undo')}</Button>
                    <Button size="small" icon={<RedoOutlined />} disabled={draftHistory.future.length === 0} onClick={redoDrafts}>{t('map.entry.redo')}</Button>
                    <Button size="small" type={entryTool === 'editVertex' ? 'primary' : 'default'} icon={<NodeIndexOutlined />} disabled={scaleLockedNow || selectedDraftIds.length === 0} onClick={() => chooseEntryTool('editVertex')}>{t('map.entry.vertexEdit')}</Button>
                    <Button size="small" type={entryTool === 'move' ? 'primary' : 'default'} icon={<NodeIndexOutlined />} disabled={scaleLockedNow || selectedDraftIds.length === 0} onClick={() => chooseEntryTool('move')}>{t('map.entry.move')}</Button>
                    <span className="dock-sep" />
                    <InputNumber size="small" value={angleInput} onChange={(v) => setAngleInput(Number(v ?? 0))} aria-label={t('map.entry.angle')} style={{ width: 72 }} />
                    <Button size="small" disabled={selectedDraftIds.length === 0} onClick={rotateSelected}>{t('map.entry.rotate')}</Button>
                    <Button size="small" disabled={selectedDraftIds.length === 0} onClick={applySymbolAngle}>{t('map.entry.symbolAngle')}</Button>
                    <Button size="small" disabled={selectedDraftIds.length === 0} onClick={alignSymbolAngle}>{t('map.entry.align')}</Button>
                    <span className="dock-sep" />
                    <InputNumber size="small" addonAfter="m" min={-5000} max={5000} value={offsetMeters} aria-label={t('map.entry.offsetMeters')} onChange={(v) => setOffsetMeters(Number(v ?? 0))} style={{ width: 108 }} />
                    <Button size="small" disabled={selectedDraftIds.length === 0} onClick={() => offsetSelected('left')}>{t('map.entry.offsetLeft')}</Button>
                    <Button size="small" disabled={selectedDraftIds.length === 0} onClick={() => offsetSelected('right')}>{t('map.entry.offsetRight')}</Button>
                    <Button size="small" disabled={selectedDraftIds.length === 0} onClick={() => offsetSelected('both')}>{t('map.entry.offsetBoth')}</Button>
                    <Button size="small" danger disabled={selectedDraftIds.length < 2} onClick={mergeSelected}>{t('map.entry.merge')}</Button>
                    <span className="dock-sep" />
                    <Button size="small" icon={<CopyOutlined />} disabled={selectedDraftIds.length === 0} onClick={copySelected}>{t('map.entry.copySelected')}</Button>
                    <InputNumber size="small" addonBefore="ΔX" addonAfter="m" value={moveDx} onChange={(v) => setMoveDx(Number(v ?? 0))} style={{ width: 128 }} />
                    <InputNumber size="small" addonBefore="ΔY" addonAfter="m" value={moveDy} onChange={(v) => setMoveDy(Number(v ?? 0))} style={{ width: 128 }} />
                    <Button size="small" disabled={selectedDraftIds.length === 0} onClick={moveSelected}>{t('map.entry.applyMove')}</Button>
                    <span className="dock-sep" />
                    <span className="dock-label">{t('map.entry.pattern')}</span>
                    <InputNumber size="small" min={1} max={20} value={patternRows} onChange={(v) => setPatternRows(Number(v ?? 1))} aria-label={t('map.entry.rows')} style={{ width: 60 }} />
                    <span className="dock-sep">×</span>
                    <InputNumber size="small" min={1} max={20} value={patternCols} onChange={(v) => setPatternCols(Number(v ?? 1))} aria-label={t('map.entry.cols')} style={{ width: 60 }} />
                    <InputNumber size="small" addonAfter="m" value={patternDx} onChange={(v) => setPatternDx(Number(v ?? 0))} aria-label={t('map.entry.spacingX')} style={{ width: 102 }} />
                    <InputNumber size="small" addonAfter="m" value={patternDy} onChange={(v) => setPatternDy(Number(v ?? 0))} aria-label={t('map.entry.spacingY')} style={{ width: 102 }} />
                    <Button size="small" disabled={selectedDraftIds.length === 0} onClick={applyPattern}>{t('map.entry.applyPattern')}</Button>
                    <Button size="small" icon={<DeleteOutlined />} disabled={drafts.length === 0} onClick={clearQueue}>{t('map.entry.clearQueue')}</Button>
                  </div>
                  <div className="entry-meta-panel">
                    <div className="entry-meta-head">
                      <strong><SaveOutlined /> مشخصات عارضه برای ثبت نهایی</strong>
                      <span>{selectedDraft ? `در حال ویرایش: ${selectedDraft.name}` : drafts.length ? 'یک پیش‌نویس را از صف انتخاب کنید' : 'ابتدا با ابزارهای بالا روی نقشه ترسیم کنید'}</span>
                    </div>
                    {selectedDraft ? (() => {
                      const selectedType = entryEntityTypes.find((type) => type.id === selectedDraft.entityTypeId);
                      const schemaFields = selectedType?.schema?.fields ?? [];
                      return (
                        <div className="entry-meta-grid">
                          <label>نوع عارضه *
                            <Select size="small" showSearch optionFilterProp="label" placeholder="نوع را انتخاب کنید" value={selectedDraft.entityTypeId || undefined}
                              options={compatibleEntryTypes.map((type) => ({ value: type.id, label: `${type.title} (${({ Point: 'نقطه', LineString: 'خط', Polygon: 'چندضلعی' } as Record<string, string>)[type.geometryKind] ?? type.geometryKind})` }))}
                              onChange={(v) => { const nextType = entryEntityTypes.find((type) => type.id === String(v)); if (nextType) applyEntryType(selectedDraft.id, nextType); }} />
                          </label>
                          <label>امور *
                            <Select size="small" placeholder="امور را انتخاب کنید" value={selectedDraft.areaId || undefined} options={entryAreas.map((area) => ({ value: area.id, label: area.title }))} onChange={(v) => updateDraft(selectedDraft.id, { areaId: String(v) })} />
                          </label>
                          <label>کد کسب‌وکار *
                            <input dir="ltr" value={selectedDraft.businessCode ?? ''} placeholder="مثلاً SS-901" onChange={(e) => updateDraft(selectedDraft.id, { businessCode: e.target.value })} />
                          </label>
                          {schemaFields.map((field) => (
                            <label key={field.key}>{field.title}{field.required ? ' *' : ''}{field.unit ? ` (${field.unit})` : ''}
                              {field.type === 'enum' ? (
                                <Select size="small" placeholder="انتخاب کنید" value={selectedDraft.attrs?.[field.key] || undefined} options={(field.enumValues ?? []).map((ev) => ({ value: ev.code, label: ev.title }))} onChange={(v) => updateDraft(selectedDraft.id, { attrs: { ...(selectedDraft.attrs ?? {}), [field.key]: String(v) } })} />
                              ) : field.type === 'boolean' ? (
                                <Select size="small" value={String(selectedDraft.attrs?.[field.key] ?? false)} options={[{ value: 'true', label: t('common.yes') }, { value: 'false', label: t('common.no') }]} onChange={(v) => updateDraft(selectedDraft.id, { attrs: { ...(selectedDraft.attrs ?? {}), [field.key]: v === 'true' } })} />
                              ) : field.type === 'integer' || field.type === 'decimal' ? (
                                <InputNumber size="small" style={{ width: '100%' }} step={field.type === 'decimal' ? 0.1 : 1} value={typeof selectedDraft.attrs?.[field.key] === 'number' ? selectedDraft.attrs[field.key] : undefined} onChange={(v) => updateDraft(selectedDraft.id, { attrs: { ...(selectedDraft.attrs ?? {}), [field.key]: v === null || v === undefined ? undefined : Number(v) } })} />
                              ) : (
                                <Input size="small" value={selectedDraft.attrs?.[field.key] ?? ''} onChange={(e) => updateDraft(selectedDraft.id, { attrs: { ...(selectedDraft.attrs ?? {}), [field.key]: e.target.value } })} />
                              )}
                            </label>
                          ))}
                        </div>
                      );
                    })() : null}
                    <div className="entry-meta-actions">
                      <span>{drafts.length ? `در صف ثبت: ${drafts.length.toLocaleString('fa-IR')} پیش‌نویس` : 'برای درج پست انتقال، ابزار «چندضلعی»، «مستطیل» یا «دایره» را انتخاب و محدوده پست را روی نقشه رسم کنید؛ سپس مشخصات را کامل و ثبت نهایی کنید.'}</span>
                      <Button type="primary" size="small" icon={<CloudUploadOutlined />} loading={postingDrafts} disabled={drafts.length === 0} onClick={() => { void finalizeEntryDrafts(); }}>ثبت نهایی در سرور</Button>
                    </div>
                  </div>
                  <div className="draft-queue" aria-label={t('map.entry.queue')}>
                    <div className="draft-queue-head">
                      <strong>{t('map.entry.queue')}</strong>
                      <span>{drafts.length} · {t('map.entry.selectedCount', { count: selectedDraftIds.length })}</span>
                      <span className="draft-legend"><i style={{ background: DRAFT_COLORS.new }} />{t('map.entry.new')}<i style={{ background: DRAFT_COLORS.edited }} />{t('map.entry.edited')}<i style={{ background: DRAFT_COLORS.merged }} />{t('map.entry.merged')}</span>
                      {entryTool !== 'select' ? <Tag color="blue">{t('map.entry.modeHint')}</Tag> : null}
                    </div>
                    {drafts.length === 0 ? <div className="draft-empty">{t('map.entry.emptyQueue')} — {t('map.entry.hint')}</div> : (
                      <div className="draft-cards">
                        {drafts.map((draft) => {
                          const selected = selectedDraftIds.includes(draft.id);
                          return (
                            <div key={draft.id} className={`draft-card draft-card--${draft.changeType}${selected ? ' selected' : ''}`} onClick={() => setSelectedDraftIds([draft.id])}>
                              <Checkbox checked={selected} onClick={(e) => e.stopPropagation()} onChange={(e) => setSelectedDraftIds((prev) => e.target.checked ? (prev.includes(draft.id) ? prev : [...prev, draft.id]) : prev.filter((id) => id !== draft.id))} aria-label={draft.name} />
                              <span className="draft-dot" style={{ background: DRAFT_COLORS[draft.changeType] }} />
                              <span className="draft-name">{draft.name}<small>{draft.geometry.type}</small></span>
                              <Tag color={draft.changeType === 'new' ? 'green' : draft.changeType === 'edited' ? 'orange' : 'purple'}>{t(`map.entry.${draft.changeType}`)}</Tag>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              ) : null}

              {bottomTab === 'results' ? (
                <div className="dock-body results-dock">
                  <div className="dock-toolbar">
                    <strong>{t('map.search.results')}</strong>
                    <span className="result-summary">{searchSummary ?? t('map.search.resultCount', { count: searchResultFeatures.length })}</span>
                    <span className="dock-sep" />
                    <span className="dock-label">{t('map.search.results')}:</span>
                    <Segmented size="small" value={searchDisplay} onChange={(v) => setSearchDisplay(v as 'items' | 'clusters')} options={[{ value: 'items', label: t('map.search.displayItems') }, { value: 'clusters', label: t('map.search.displayClusters') }]} />
                    <Button size="small" danger icon={<DeleteOutlined />} onClick={clearSearch}>{t('map.search.clear')}</Button>
                    <span className="dock-note">{searchMode === 'filter' ? t('map.search.filterActive') : t('map.search.queryActive')}</span>
                  </div>
                  <div className="dock-scroll">
                    <Table<GeoFeature>
                      size="small" rowKey="id" pagination={{ pageSize: 6, hideOnSinglePage: true, size: 'small' }} scroll={{ x: 760, y: 190 }}
                      dataSource={searchResultFeatures} locale={{ emptyText: t('map.search.noResults') }}
                      onRow={(record) => ({ onClick: () => selectSearchRow(record.id), className: selectedFeatureId === record.id ? 'row-selected' : '' })}
                      columns={[
                        { title: t('common.code'), dataIndex: ['properties', 'businessCode'], key: 'code', width: 120, render: (v: string) => <strong dir="ltr">{v}</strong> },
                        { title: t('common.layer'), key: 'layer', width: 160, render: (_: unknown, r: GeoFeature) => layerById.get(r.properties.layerId)?.title ?? r.properties.layerCode },
                        { title: t('common.type'), key: 'type', width: 130, render: (_: unknown, r: GeoFeature) => typeById.get(r.properties.typeId)?.title ?? r.properties.typeCode },
                        { title: t('common.area'), key: 'area', width: 150, render: (_: unknown, r: GeoFeature) => r.properties.areaTitle ?? '—' },
                        { title: t('common.status'), key: 'state', width: 90, render: (_: unknown, r: GeoFeature) => <Tag color="green">{r.properties.state}</Tag> },
                        { title: t('map.popup.title'), key: 'attrs', render: (_: unknown, r: GeoFeature) => Object.entries(r.properties.attrs ?? {}).slice(0, 4).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ') || '—' },
                      ]}
                    />
                  </div>
                </div>
              ) : null}

              {bottomTab === 'monitor' ? (
                <div className="dock-body monitor-dock">
                  <div className="dock-toolbar">
                    <Checkbox checked={monitorDisplay.showDefects} onChange={(e) => setMonitorDisplayPersisted((p) => ({ ...p, showDefects: e.target.checked }))}>{t('map.monitor.defects')}</Checkbox>
                    <Segmented size="small" value={monitorDisplay.defectMode} onChange={(v) => setMonitorDisplayPersisted((p) => ({ ...p, defectMode: v as DefectDisplayMode }))} options={[{ value: 'list', label: t('map.monitor.list') }, { value: 'cluster', label: t('map.monitor.cluster') }, { value: 'heat', label: t('map.monitor.heat') }]} />
                    <Checkbox checked={monitorDisplay.showIncidents} onChange={(e) => setMonitorDisplayPersisted((p) => ({ ...p, showIncidents: e.target.checked }))}>{t('map.monitor.incidents')}</Checkbox>
                    <Segmented size="small" value={monitorDisplay.incidentMode} onChange={(v) => setMonitorDisplayPersisted((p) => ({ ...p, incidentMode: v as 'items' | 'cluster' }))} options={[{ value: 'items', label: t('map.monitor.items') }, { value: 'cluster', label: t('map.monitor.cluster') }]} />
                    <Checkbox checked={monitorDisplay.showVisitBases} onChange={(e) => setMonitorDisplayPersisted((p) => ({ ...p, showVisitBases: e.target.checked }))}>{t('map.monitor.visitBases')}</Checkbox>
                    <Checkbox checked={monitorDisplay.showGps} onChange={(e) => setMonitorDisplayPersisted((p) => ({ ...p, showGps: e.target.checked }))}>{t('map.monitor.gps')}</Checkbox>
                    <Checkbox checked={monitorDisplay.showVisitPolygon} onChange={(e) => setMonitorDisplayPersisted((p) => ({ ...p, showVisitPolygon: e.target.checked }))}>{t('map.monitor.visitPolygon')}</Checkbox>
                    <Checkbox checked={monitorDisplay.spatialDefectFilter} disabled={!monitoring.visitPolygon} onChange={(e) => setMonitorDisplayPersisted((p) => ({ ...p, spatialDefectFilter: e.target.checked }))}>{t('map.monitor.spatialFilter')}</Checkbox>
                  </div>
                  <div className="dock-toolbar">
                    <Button size="small" type={monitorTool === 'drawVisit' ? 'primary' : 'default'} icon={<BorderOutlined />} onClick={() => { setMonitorTool((prev) => prev === 'drawVisit' ? null : 'drawVisit'); setEntryTool('select'); }}>{t('map.monitor.drawVisit')}</Button>
                    <Button size="small" icon={<ClearOutlined />} disabled={!monitoring.visitPolygon} onClick={() => { setMonitoring((p) => ({ ...p, visitPolygon: null })); setMonitorDisplayPersisted((p) => ({ ...p, spatialDefectFilter: false })); }}>{t('map.monitor.clearVisit')}</Button>
                    <span className="dock-sep" />
                    <Button size="small" type={monitorTool === 'drawGps' ? 'primary' : 'default'} icon={<NodeIndexOutlined />} onClick={() => { setMonitorTool((prev) => prev === 'drawGps' ? null : 'drawGps'); setEntryTool('select'); }}>{t('map.monitor.drawGps')}</Button>
                    <Button size="small" type={gpsTracking ? 'primary' : 'default'} icon={<EnvironmentOutlined />} onClick={startGpsTracking}>{t('map.monitor.gpsTrack')}</Button>
                    <Button size="small" icon={<DeleteOutlined />} onClick={() => { stopGpsTracking(); setMonitoring((p) => ({ ...p, gpsRoute: [] })); }}>{t('map.monitor.clearGps')}</Button>
                    <span className="dock-sep" />
                    <Button size="small" icon={<DownloadOutlined />} onClick={exportMobile}>{t('map.monitor.mobileExport')}</Button>
                    <span className="dock-note">{monitorDisplay.defectMode === 'heat' ? t('map.monitor.heatHint') : monitorTool ? t('map.monitor.drawHint') : t('map.monitor.mobileDesc')}</span>
                  </div>
                  <div className="monitor-lists">
                    <div className="monitor-list">
                      <h5>{t('map.monitor.defects')} <Tag color="red">{visibleDefects.length}</Tag></h5>
                      {visibleDefects.length === 0 ? <div className="dock-note">{t('map.monitor.noDefects')}</div> : visibleDefects.map((d) => (
                        <button key={d.id} type="button" className={`monitor-row severity-${d.severity}${monitorPopup?.kind === 'defect' && monitorPopup.id === d.id ? ' active' : ''}`} onClick={() => selectMonitor('defect', d.id)}>
                          <span className="monitor-dot" /><span className="monitor-row-main"><strong>{language === 'en' ? d.titleEn : d.title}</strong><small dir="ltr">{d.code} · {d.area}</small></span>
                          <Tag color={d.severity === 'critical' ? 'red' : d.severity === 'major' ? 'orange' : 'blue'}>{t(`map.monitor.${d.severity}`)}</Tag>
                        </button>
                      ))}
                    </div>
                    <div className="monitor-list">
                      <h5>{t('map.monitor.incidents')} <Tag color="red">{monitoring.incidents.length}</Tag></h5>
                      {monitoring.incidents.map((i) => (
                        <button key={i.id} type="button" className={`monitor-row severity-${i.severity}${monitorPopup?.kind === 'incident' && monitorPopup.id === i.id ? ' active' : ''}`} onClick={() => selectMonitor('incident', i.id)}>
                          <span className="monitor-dot incident-dot" /><span className="monitor-row-main"><strong>{language === 'en' ? i.titleEn : i.title}</strong><small dir="ltr">{i.code} · {i.type}</small></span>
                          <Tag color={i.status === 'closed' ? 'default' : i.status === 'open' ? 'orange' : 'red'}>{t(`map.monitor.${i.status}`)}</Tag>
                        </button>
                      ))}
                    </div>
                    <div className="monitor-list">
                      <h5>{t('map.monitor.visitBases')} <Tag color="cyan">{monitoring.visitBases.length}</Tag></h5>
                      {monitoring.visitBases.map((b) => (
                        <button key={b.id} type="button" className={`monitor-row base-row${monitorPopup?.kind === 'visitBase' && monitorPopup.id === b.id ? ' active' : ''}`} onClick={() => selectMonitor('visitBase', b.id)}>
                          <span className="monitor-row-main"><strong>{language === 'en' ? b.titleEn : b.title}</strong><small>{b.team} · {b.completedVisits}/{b.plannedVisits} {t('map.monitor.visits')}</small></span>
                          <span className="base-progress"><span style={{ width: `${b.progress}%` }} /><em>{b.progress}%</em></span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}

              {bottomTab === 'table' ? (
                <div className="dock-body table-dock-body">
                  <LayerAttributeTable
                    layers={tableLayers}
                    selectedLayerId={tableLayerId}
                    onLayerChange={(layerId) => setTableLayerId(layerId)}
                    features={features}
                    typeById={typeById}
                    language={language}
                    onFeatureClick={(featureId) => {
                      setSelectedFeatureId(featureId);
                      fitFeatureIds([featureId], 17, 300);
                      const feature = featureMapRef.current.get(featureId);
                      const center = feature ? featureCenter3857(feature) : null;
                      const pixel = center ? mapRef.current?.getPixelFromCoordinate(center) : null;
                      setIdentify({ featureId, pixel: (pixel as [number, number]) ?? [360, 160] });
                      setMonitorPopup(null);
                    }}
                  />
                </div>
              ) : null}
            </section>
          ) : null}
        </div>

        <Drawer
          open={panel !== null} onClose={() => setPanel(null)} width={388} destroyOnHidden={false}
          placement={language === 'en' ? 'left' : 'right'} title={panel ? panelTitle[panel] : ''} className="map-panel-drawer"
          aria-label={panel ? panelTitle[panel] : ''}
        >
          {panel === 'layers' ? (
            <div className="layers-panel">
              <div className="layers-overview">
                <div className="layers-overview-copy">
                  <strong>{t('map.layers.activeSummary', { visible: displayCount(visibleLayerCount), total: displayCount(orgLayers.length) })}</strong>
                  <small>{t('map.layers.featureCount', { n: displayCount(features.length) })}{areas.length > 0 ? ` · ${displayCount(areas.length)} ${t('common.area')}` : ''}</small>
                </div>
                <div className="layers-overview-actions">
                  <Button type="text" size="small" onClick={() => setAllOrgLayersVisible(true)}>{t('map.layers.showAll')}</Button>
                  <Button type="text" size="small" onClick={() => setAllOrgLayersVisible(false)}>{t('map.layers.hideAll')}</Button>
                </div>
              </div>

              {areaGroups.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('map.layers.noLayers')} /> : (
                <div className="layers-tree">
                  {areaGroups.map(({ area, layers: areaLayers }) => {
                    const checks = areaLayers.map(({ layer }) => isLayerVisibleInArea(layer, area));
                    const allChecked = checks.length > 0 && checks.every(Boolean);
                    const someChecked = checks.some(Boolean) && !allChecked;
                    const total = areaLayers.reduce((sum, item) => sum + item.count, 0);
                    const collapsed = collapsedAreaIds[area.id] === true;
                    const toggleCollapsed = () => setCollapsedAreaIds((prev) => ({ ...prev, [area.id]: !prev[area.id] }));
                    return (
                      <section key={area.id} className={`layer-area-node${collapsed ? ' is-collapsed' : ''}`}>
                        <div className="layer-area-head">
                          <button type="button" className="layer-area-chevron" aria-expanded={!collapsed} aria-label={area.title} onClick={toggleCollapsed}>
                            <RightOutlined className={collapsed ? '' : 'open'} />
                          </button>
                          <span className="layer-area-icon"><EnvironmentOutlined /></span>
                          <button type="button" className="layer-area-title" onClick={toggleCollapsed}>{area.title}</button>
                          <span className="layer-area-count">{displayCount(total)}</span>
                          <Tooltip title={allChecked ? t('map.layers.hideAreaLayers') : t('map.layers.showAreaLayers')}>
                            <Button
                              type="text" size="small"
                              className={`layer-area-visibility${allChecked ? ' is-on' : someChecked ? ' is-partial' : ''}`}
                              icon={<EyeOutlined />} aria-pressed={allChecked}
                              aria-label={allChecked ? t('map.layers.hideAreaLayers') : t('map.layers.showAreaLayers')}
                              onClick={() => toggleAreaVisibility(area, areaLayers.map((item) => item.layer), !allChecked)}
                            />
                          </Tooltip>
                        </div>
                        {!collapsed ? (
                          <div className="layer-area-body">
                            {renderLayerTreeNodes(area, buildAreaLayerTree(areaLayers))}
                          </div>
                        ) : null}
                      </section>
                    );
                  })}
                </div>
              )}

              {externalLayers.length > 0 ? (
                <div className="layers-external">
                  <div className="layers-block-title">{t('map.layers.externalGroup')}<span className="layers-count">{displayCount(externalLayers.length)}</span></div>
                  <div className="layers-external-list">
                    {externalLayers.map(({ pref, layer }) => (
                      <div className="layers-external-row" key={layer.id}>
                        <span className="legend-swatch legend-point" style={{ background: pref.color }} />
                        <span className="layer-card-title layers-external-title">{pref.title || layer.title}</span>
                        <Tooltip title={t('map.attributeTable.title')}>
                          <Button type="text" size="small" className="layer-table-trigger" icon={<TableOutlined />} aria-label={`${t('map.attributeTable.title')} - ${pref.title || layer.title}`} onClick={() => openLayerTable(layer.id)} />
                        </Tooltip>
                        <Tooltip title={t('map.external.zoom')}>
                          <Button type="text" size="small" className="layers-icon-btn" icon={<AimOutlined />} aria-label={`${t('map.external.zoom')} ${pref.title || layer.title}`} onClick={() => fitExternalLayerById(layer.id)} />
                        </Tooltip>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <details className="layers-legend">
                <summary>
                  <span className="layers-legend-label">{t('map.layers.legend')}</span>
                  <span className="layers-legend-tail"><span className="layers-count">{displayCount(legendLayers.length)}</span><RightOutlined className="layers-legend-chevron" /></span>
                </summary>
                {legendLayers.length === 0 ? <div className="panel-note layers-legend-empty">{t('map.layers.noLayers')}</div> : (
                  <div className="legend-grid">
                    {legendLayers.map((l) => {
                      const color = externalPrefs.find((p) => p.layerId === l.id)?.color ?? styleColor({ ...(l.style ?? {}), ...(layerPrefs[l.id]?.style ?? {}) });
                      return <div className="legend-item" key={l.id}><span className={`legend-swatch legend-${l.geometryKind.toLowerCase()}`} style={{ color, background: l.geometryKind === 'Point' ? color : undefined, borderColor: color }} />{l.title}</div>;
                    })}
                  </div>
                )}
              </details>
              <div className="layers-footnote"><InfoCircleOutlined /><span>{t('map.savedLocal')}</span></div>
            </div>
          ) : null}

          {panel === 'basemap' ? (
            <div className="panel-stack basemap-panel">
              {basemapError ? <Alert type="warning" showIcon title={language === 'en' ? 'Some tiles failed to load.' : 'برخی کاشی‌ها بارگذاری نشدند.'} /> : null}
              <div className="panel-section-title">{t('map.basemap.public')}</div>
              <div className="basemap-list">
                {visibleBasemaps.map((preset) => (
                  <button key={preset.key} type="button" className={`basemap-choice${basemapKey === preset.key ? ' active' : ''}`} onClick={() => setBasemapKey(preset.key)}>
                    <span className="basemap-thumb" style={{ background: preset.key.includes('satellite') ? 'linear-gradient(135deg,#334155,#0f172a)' : preset.key.includes('terrain') ? 'linear-gradient(135deg,#d9e8cb,#a3b899)' : preset.key.includes('hybrid') ? 'linear-gradient(135deg,#334155,#0f766e)' : 'linear-gradient(135deg,#dbeafe,#a7f3d0)' }}>{preset.key.includes('google') ? 'G' : preset.key.includes('wiki') ? 'W' : 'OSM'}</span>
                    <span className="basemap-choice-text"><strong>{language === 'en' ? preset.titleEn : preset.titleFa}</strong><small>{preset.attribution}</small></span>
                    <Tag color="green">{t('map.basemap.online')}</Tag>
                  </button>
                ))}
              </div>
              <div className="panel-section-title">{t('map.basemap.org')}</div>
              <div className="basemap-list">
                {orgBasemaps.length === 0 ? <div className="panel-note">{t('map.basemap.orgHint')}</div> : orgBasemaps.filter((b) => !hiddenBasemapKeys.includes(`org:${b.id}`)).map((b) => (
                  <button key={b.id} type="button" className={`basemap-choice${basemapKey === `org:${b.id}` ? ' active' : ''}`} onClick={() => setBasemapKey(`org:${b.id}`)}>
                    <span className="basemap-thumb org">GIS</span>
                    <span className="basemap-choice-text"><strong>{b.title}</strong><small dir="ltr">{b.protocol?.toUpperCase()} · {b.crs}</small></span>
                    <Tag color="cyan">{t('map.basemap.offline')}</Tag>
                  </button>
                ))}
              </div>
              <button type="button" className={`basemap-choice${basemapKey === 'none' ? ' active' : ''}`} onClick={() => setBasemapKey('none')}>
                <span className="basemap-thumb none">∅</span><span className="basemap-choice-text"><strong>{t('map.basemap.none')}</strong></span>
              </button>
              {selectedBasemap ? <Button danger icon={<DeleteOutlined />} onClick={removeSelectedBasemap}>{t('map.basemap.remove')}</Button> : null}
              {hiddenBasemapKeys.length > 0 ? <Button icon={<ReloadOutlined />} onClick={restoreBasemaps}>{t('map.basemap.restore')}</Button> : null}
              <div className="panel-note">{t('map.basemap.orgHint')} {language === 'en' ? 'Use Basemap administration to manage organization services.' : 'مدیریت سرویس‌های سازمانی از بخش «مدیریت نقشه پایه» انجام می‌شود.'}</div>
            </div>
          ) : null}

          {panel === 'search' ? (
            <div className="panel-stack search-drawer">
              <Segmented block value={searchMode} onChange={(v) => setSearchMode(v as 'filter' | 'query')} options={[{ value: 'filter', label: t('map.search.filterMode') }, { value: 'query', label: t('map.search.queryMode') }]} />
              {searchMode === 'filter' ? (
                <>
                  <div className="panel-section-title">{t('map.search.conditions')} <Tag>{combinator}</Tag></div>
                  {conditions.map((condition, index) => {
                    const layer = layerById.get(condition.layerId);
                    const searchFields = layer ? getSearchFields(layer, typeById.get(layer.typeId)) : [];
                    const field: SearchFieldMeta | undefined = searchFields.find((f) => f.key === condition.fieldKey);
                    const ops = operatorsForField(field?.type ?? 'string');
                    return (
                      <div key={condition.id} className="condition-card">
                        <div className="condition-head"><strong>#{index + 1}</strong>{conditions.length > 1 ? <Button type="text" size="small" danger icon={<DeleteOutlined />} aria-label={t('common.delete')} onClick={() => setConditions((prev) => prev.filter((c) => c.id !== condition.id))} /> : null}</div>
                        <Select style={{ width: '100%' }} value={condition.layerId || undefined} aria-label={t('common.layer')} options={searchableLayers.map((l) => ({ value: l.id, label: l.title }))}
                          onChange={(value) => updateCondition(condition.id, { layerId: String(value), fieldKey: 'businessCode', operator: 'contains', value: '' })} />
                        <Select style={{ width: '100%' }} value={condition.fieldKey} aria-label={t('common.field')} options={searchFields.map((f) => ({ value: f.key, label: `${f.title} — ${f.key}` }))}
                          onChange={(value) => { const nextField = searchFields.find((f) => f.key === value); updateCondition(condition.id, { fieldKey: String(value), operator: operatorsForField(nextField?.type ?? 'string')[0] ?? 'equals', value: '' }); }} />
                        <div className="condition-value-row">
                          <Select style={{ width: 116 }} value={condition.operator} aria-label={t('common.operator')} options={ops.map((op) => ({ value: op, label: SEARCH_OPERATOR_LABELS[op] }))} onChange={(value) => updateCondition(condition.id, { operator: value as SearchOperator })} />
                          {field?.type === 'enum' ? (
                            <Select style={{ flex: 1 }} value={condition.value || undefined} aria-label={t('common.value')} placeholder={t('common.value')} allowClear options={(field.enumValues ?? []).map((v) => ({ value: v.code, label: `${v.title} (${v.code})` }))} onChange={(value) => updateCondition(condition.id, { value: value == null ? '' : String(value) })} />
                          ) : field?.type === 'boolean' ? (
                            <Select style={{ flex: 1 }} value={condition.value || undefined} aria-label={t('common.value')} placeholder={t('common.value')} allowClear options={[{ value: 'true', label: t('common.yes') }, { value: 'false', label: t('common.no') }]} onChange={(value) => updateCondition(condition.id, { value: value == null ? '' : String(value) })} />
                          ) : (
                            <Input style={{ flex: 1 }} value={condition.value} aria-label={t('common.value')} placeholder={field?.type === 'integer' || field?.type === 'decimal' ? '230' : t('common.value')} onChange={(e) => updateCondition(condition.id, { value: e.target.value })} onPressEnter={runSearch} />
                          )}
                        </div>
                      </div>
                    );
                  })}
                  <div className="condition-footer">
                    <Button icon={<PlusOutlined />} onClick={addCondition}>{t('map.search.addCondition')}</Button>
                    <span>{t('map.search.combinator')}</span>
                    <Segmented size="small" value={combinator} onChange={(v) => setCombinator(v as 'AND' | 'OR')} options={[{ value: 'AND', label: t('common.and') }, { value: 'OR', label: t('common.or') }]} />
                  </div>
                  {lastUniqueValues.length > 0 ? (
                    <div className="unique-block">
                      <div className="panel-section-title">{t('map.search.uniqueValues')} <small>{t('map.search.pickValue')}</small></div>
                      <div className="unique-chips">
                        {lastUniqueValues.map((item) => <button type="button" key={item.value} className={lastCondition?.value === item.value ? 'active' : ''} onClick={() => lastCondition && updateCondition(lastCondition.id, { value: item.value })}>{item.value}<sup>{item.count}</sup></button>)}
                      </div>
                    </div>
                  ) : null}
                  <Button type="primary" block icon={<SearchOutlined />} onClick={runSearch}>{t('map.search.runFilter')}</Button>
                </>
              ) : (
                <>
                  <Select allowClear style={{ width: '100%' }} value={queryLayerId ?? undefined} placeholder={t('map.search.layerAll')} aria-label={t('map.search.scope')} options={searchableLayers.map((l) => ({ value: l.id, label: l.title }))} onChange={(v) => setQueryLayerId(v ? String(v) : null)} />
                  <label className="panel-field-label" htmlFor="advanced-query-input">{t('map.search.queryLabel')}</label>
                  <Input.TextArea id="advanced-query-input" rows={4} value={queryText} placeholder="voltage_kv >= 230 AND material = 'steel'" onChange={(e) => setQueryText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runSearch(); } }} />
                  <div className="query-hint">
                    <span>{t('map.search.fieldsHint')}:</span>
                    <div>{Array.from(new Set(fieldsFor(null).map((f) => f.value))).slice(0, 18).map((key) => <code key={key}>{key}</code>)}</div>
                    <span>{t('map.search.operatorsHint')}: <code>=</code> <code>!=</code> <code>&gt;</code> <code>&gt;=</code> <code>&lt;</code> <code>&lt;=</code> <code>LIKE</code> <code>IN (...)</code> <code>BETWEEN a AND b</code> <code>IS NULL</code> <code>AND</code> <code>OR</code> <code>NOT</code></span>
                  </div>
                  <Button type="primary" block icon={<SearchOutlined />} onClick={runSearch}>{t('map.search.runQuery')}</Button>
                </>
              )}
              {searchError ? <Alert type="error" showIcon title={t('map.search.error')} description={searchError} /> : null}
              {searchResultIds !== null ? (
                <Alert type={searchResultFeatures.length > 0 ? 'success' : 'warning'} showIcon title={searchResultFeatures.length > 0 ? t('map.search.resultCount', { count: searchResultFeatures.length }) : t('map.search.noResults')} description={searchSummary ?? undefined}
                  action={searchResultIds.length > 0 ? <Button size="small" onClick={() => setBottomTab('results')}>{t('map.search.results')}</Button> : undefined} />
              ) : null}
              {searchResultIds !== null ? <Button danger icon={<DeleteOutlined />} onClick={clearSearch}>{t('map.search.clear')}</Button> : null}
            </div>
          ) : null}

          {panel === 'style' ? (
            <div className="panel-stack style-drawer">
              <label className="panel-field-label" htmlFor="style-layer-select">{t('map.style.layer')}</label>
              <Select id="style-layer-select" style={{ width: '100%' }} value={styleLayerId ?? undefined} options={searchableLayers.map((l) => ({ value: l.id, label: l.title }))} onChange={(v) => setStyleLayerId(String(v))} />
              {activeStyleLayer ? (() => {
                const kind = activeStyleLayer.geometryKind;
                const isPoint = kind === 'Point';
                const isLine = kind === 'LineString';
                const isPolygon = kind === 'Polygon';
                return (
                <>
                  <div className="style-preview-box">
                    <div className="symbology-preview"><StylePreview style={activeStyle} geometryKind={kind} size={70} /></div>
                    <div><strong>{t('map.style.previewTitle')}</strong><small>{t('map.style.saveProfileHint')}</small></div>
                  </div>
                  {meQuery.data?.permissions?.[PERM.ADMIN_LAYERS] ? (
                    <Button size="small" icon={<SaveOutlined />} loading={savingLayerStyle} onClick={() => { void applyStyleToLayer(); }}>{t('map.style.applyToAll')}</Button>
                  ) : null}
                  {isPoint ? (
                    <div className="symbology-file-field">
                      <label className="panel-field-label" htmlFor="symbology-png">{t('map.style.pngLabel')}</label>
                      <input id="symbology-png" type="file" accept="image/png" onChange={handleActiveMarkerFile} aria-label={t('map.style.pngLabel')} className="visually-hidden" />
                      <div className="button-row">
                        <Button size="small" icon={<CloudUploadOutlined />} onClick={() => document.getElementById('symbology-png')?.click()}>{t('map.style.pngChoose')}</Button>
                        {activeStyle.markerImage ? <Button size="small" danger icon={<DeleteOutlined />} onClick={() => updateActiveStyle({ markerImage: '' })}>{t('map.style.pngRemove')}</Button> : null}
                      </div>
                      <div className="panel-note">{t('map.style.pngHint')}</div>
                    </div>
                  ) : null}
                  {isPoint && !activeStyle.markerImage ? (
                    <>
                      <label className="panel-field-label" htmlFor="symbology-shape">{t('map.style.shape')}</label>
                      <Select id="symbology-shape" aria-label={t('map.style.shape')} style={{ width: '100%' }} value={activeStyle.markerShape} options={MARKER_SHAPE_KEYS.map((v) => ({ value: v, label: t('map.style.shape_' + v) }))} onChange={(v) => updateActiveStyle({ markerShape: v as LayerStyle['markerShape'] })} />
                    </>
                  ) : null}
                  {isPoint && !activeStyle.markerImage ? (
                    <div className="form-row">
                      <label>{t('map.style.markerColor')}<input type="color" value={activeStyle.fillColor} onChange={(e) => updateActiveStyle({ fillColor: e.target.value })} /></label>
                      <label>{t('map.style.markerSize')}<InputNumber size="small" min={3} max={30} value={activeStyle.radius} onChange={(v) => updateActiveStyle({ radius: Number(v ?? 6) })} /></label>
                    </div>
                  ) : null}
                  {isPoint && activeStyle.markerImage ? (
                    <div className="form-row">
                      <label>{t('map.style.pngSize')}<InputNumber size="small" min={3} max={30} value={activeStyle.radius} onChange={(v) => updateActiveStyle({ radius: Number(v ?? 6) })} /></label>
                    </div>
                  ) : null}
                  {isPolygon ? (
                    <div className="form-row">
                      <label>{t('map.style.fillColor')}<input type="color" value={activeStyle.fillColor} onChange={(e) => updateActiveStyle({ fillColor: e.target.value })} /></label>
                      <label>{t('map.style.fillOpacityPercent')}<InputNumber size="small" min={5} max={100} step={5} value={Math.round(activeStyle.fillOpacity * 100)} onChange={(v) => updateActiveStyle({ fillOpacity: Number(v ?? 30) / 100 })} /></label>
                    </div>
                  ) : null}
                  {!activeStyle.markerImage ? (
                    <>
                      <div className="form-row">
                        <label>{isLine ? t('map.style.lineColor') : t('map.style.borderColor')}<input type="color" value={activeStyle.strokeColor} onChange={(e) => updateActiveStyle({ strokeColor: e.target.value, ...(isLine ? { color: e.target.value } : {}) })} /></label>
                        {isLine || isPolygon ? (
                          <label>{t('map.style.lineDash')}<Select size="small" value={activeStyle.lineDash} options={LINE_DASH_KEYS.map((v) => ({ value: v, label: t('map.style.dash_' + v) }))} onChange={(v) => updateActiveStyle({ lineDash: v as LayerStyle['lineDash'] })} /></label>
                        ) : null}
                      </div>
                      <div className="form-row">
                        <label>{isLine ? t('map.style.strokeWidthLine') : t('map.style.strokeWidthBorder')}<InputNumber size="small" min={0.5} max={20} step={0.5} value={activeStyle.strokeWidth} onChange={(v) => updateActiveStyle({ strokeWidth: Number(v ?? 2) })} /></label>
                      </div>
                    </>
                  ) : null}
                  {isPolygon ? (
                    <>
                      <label className="panel-field-label" htmlFor="symbology-hatch">{t('map.style.hatchPattern')}</label>
                      <Select id="symbology-hatch" aria-label={t('map.style.hatchPattern')} style={{ width: '100%' }} value={activeStyle.hatchPattern} options={HATCH_PATTERN_KEYS.map((v) => ({ value: v, label: t('map.style.hatch_' + v) }))} onChange={(v) => updateActiveStyle({ hatchPattern: v as LayerStyle['hatchPattern'] })} />
                      {activeStyle.hatchPattern !== 'none' ? (
                        <>
                          <div className="form-row">
                            <label>{t('map.style.hatchColor')}<input type="color" value={activeStyle.hatchColor} onChange={(e) => updateActiveStyle({ hatchColor: e.target.value })} /></label>
                            <label>{t('map.style.hatchOpacity')}<InputNumber size="small" min={5} max={100} step={5} value={Math.round(activeStyle.hatchOpacity * 100)} onChange={(v) => updateActiveStyle({ hatchOpacity: Number(v ?? 65) / 100 })} /></label>
                          </div>
                          <label className="panel-field-label">{t('map.style.hatchSpacing')}<InputNumber size="small" min={3} max={24} step={1} value={activeStyle.hatchSpacing} onChange={(v) => updateActiveStyle({ hatchSpacing: Number(v ?? 8) })} /></label>
                        </>
                      ) : null}
                    </>
                  ) : null}
                  <div className="slider-row"><label>{t('map.style.opacity')}</label><Slider min={0.1} max={1} step={0.05} value={activeStylePref.opacity ?? 1} onChange={(v) => updateLayerPref(activeStyleLayer.id, { opacity: v })} /><b>{Math.round((activeStylePref.opacity ?? 1) * 100)}%</b></div>
                  <div className="panel-section-title">{t('map.style.labelField')}</div>
                  <Select allowClear style={{ width: '100%' }} placeholder={t('map.style.noLabel')} value={activeStylePref.label?.field} options={styleFieldOptions} onChange={(v) => updateLayerPref(activeStyleLayer.id, { label: v ? { field: String(v), color: '#142622', fontSize: 11, minZoom: 10, maxZoom: 19 } : null })} />
                  {activeStylePref.label ? (
                    <>
                      <div className="form-row">
                        <label>{t('map.style.labelColor')}<input type="color" value={activeStylePref.label.color} onChange={(e) => updateLayerPref(activeStyleLayer.id, { label: { ...activeStylePref.label!, color: e.target.value } })} /></label>
                        <label>{t('map.style.fontSize')}<InputNumber size="small" min={8} max={28} value={activeStylePref.label.fontSize} onChange={(v) => updateLayerPref(activeStyleLayer.id, { label: { ...activeStylePref.label!, fontSize: Number(v ?? 11) } })} /></label>
                      </div>
                      <div className="form-row">
                        <label>{t('map.style.fromZoom')}<InputNumber size="small" min={2} max={22} value={activeStylePref.label.minZoom} onChange={(v) => updateLayerPref(activeStyleLayer.id, { label: { ...activeStylePref.label!, minZoom: Number(v ?? 10) } })} /></label>
                        <label>{t('map.style.toZoom')}<InputNumber size="small" min={2} max={22} value={activeStylePref.label.maxZoom} onChange={(v) => updateLayerPref(activeStyleLayer.id, { label: { ...activeStylePref.label!, maxZoom: Number(v ?? 19) } })} /></label>
                      </div>
                    </>
                  ) : null}
                  <div className="panel-section-title">{t('map.style.tooltipFields')}</div>
                  <Select mode="multiple" allowClear style={{ width: '100%' }} placeholder={t('map.style.noTooltip')} value={activeStylePref.tooltipFields ?? []} options={styleFieldOptions} onChange={(v) => updateLayerPref(activeStyleLayer.id, { tooltipFields: v.map(String) })} />
                </>
                );
              })() : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('map.layers.noLayers')} />}
            </div>
          ) : null}

          {panel === 'thematic' ? (
            <div className="panel-stack thematic-drawer">
              <Checkbox checked={thematicState.enabled} onChange={(e) => setThematicState((p) => ({ ...p, enabled: e.target.checked }))}>{t('map.thematic.enable')}</Checkbox>
              <label className="panel-field-label" htmlFor="thematic-scope">{t('map.thematic.scope')}</label>
              <Select id="thematic-scope" allowClear style={{ width: '100%' }} placeholder={t('map.search.layerAll')} value={thematicState.layerId ?? undefined} options={searchableLayers.map((l) => ({ value: l.id, label: l.title }))} onChange={(v) => setThematicState((p) => ({ ...p, layerId: v ? String(v) : null, field1: '', field2: null }))} />
              <label className="panel-field-label" htmlFor="thematic-field1">{t('map.thematic.field1')}</label>
              <Select id="thematic-field1" style={{ width: '100%' }} value={thematicState.field1 || undefined} placeholder={t('map.thematic.field1')} options={thematicFieldOptions} onChange={(v) => setThematicState((p) => ({ ...p, field1: String(v), enabled: true }))} />
              <label className="panel-field-label" htmlFor="thematic-field2">{t('map.thematic.field2')}</label>
              <Select id="thematic-field2" allowClear style={{ width: '100%' }} value={thematicState.field2 ?? undefined} placeholder={t('map.thematic.field2')} options={thematicFieldOptions} onChange={(v) => setThematicState((p) => ({ ...p, field2: v ? String(v) : null }))} />
              <div className="panel-note">{t('map.thematic.hint')}</div>
              {thematicState.enabled && thematicState.field1 ? (
                <>
                  <div className="panel-section-title">{t('map.thematic.legend')}</div>
                  <div className="thematic-legend">
                    {thematicResult.legend.map((item) => (
                      <div key={item.key} className="thematic-legend-item"><span style={{ background: item.color }} /><strong>{item.label}</strong><small>{item.count}</small></div>
                    ))}
                  </div>
                </>
              ) : <Alert type="info" showIcon title={t('map.thematic.required')} />}
            </div>
          ) : null}

          {panel === 'profiles' ? (
            <div className="panel-stack profiles-drawer">
              {!canProfiles ? <Alert type="warning" showIcon title={t('map.profiles.loginRequired')} /> : (
                <>
                  <Alert type="info" showIcon title={t('map.profiles.savedIncludes')} />
                  <div className="current-profile-card">
                    <div><small>{t('map.profiles.current')}</small><strong>{activeProfile ? activeProfile.name : t('map.basemap.none')}</strong>{activeProfile ? <Tag color={activeProfile.isSystem ? 'blue' : 'green'}>{activeProfile.isSystem ? t('map.profiles.system') : t('map.profiles.own')}</Tag> : null}</div>
                    <Space wrap>
                      <Button type="primary" size="small" icon={<SaveOutlined />} loading={savingProfile} onClick={() => { void quickSaveProfile(); }}>{t('map.profiles.saveCurrent')}</Button>
                      <Button size="small" icon={<PlusOutlined />} onClick={() => { setSaveProfileName(activeProfile && !activeProfile.isSystem ? `${activeProfile.name} - ${language === 'en' ? 'copy' : 'کپی'}` : ''); setSaveProfileOpen(true); }}>{t('map.profiles.saveAs')}</Button>
                    </Space>
                  </div>
                  {systemProfile ? (
                    <div className="profile-card">
                      <div><Tag color="blue">{t('map.profiles.system')}</Tag><strong>{systemProfile.name}</strong><small>{systemProfile.description}</small></div>
                      <Space wrap><Button size="small" type={activeProfileId === systemProfile.id ? 'primary' : 'default'} onClick={() => { applyProfile(systemProfile); message.success(t('map.profiles.loaded')); }}>{t('map.profiles.load')}</Button><Button size="small" icon={<CopyOutlined />} onClick={() => { void copyProfile(systemProfile); }}>{t('map.profiles.copy')}</Button></Space>
                    </div>
                  ) : null}
                  <div className="panel-section-title">{t('map.profiles.own')}</div>
                  {ownProfiles.length === 0 ? <div className="panel-note">{t('map.profiles.noProfiles')}</div> : ownProfiles.map((profile) => (
                    <div key={profile.id} className={`profile-card${activeProfileId === profile.id ? ' active' : ''}`}>
                      <div><strong>{profile.name}</strong>{profile.isDefault ? <Tag color="gold">{t('map.profiles.setDefault')}</Tag> : null}<small>{profile.description || formatDateTime(profile.updatedAtUtc, language)}</small></div>
                      <Space wrap>
                        <Button size="small" type={activeProfileId === profile.id ? 'primary' : 'default'} onClick={() => { applyProfile(profile); message.success(t('map.profiles.loaded')); }}>{t('map.profiles.load')}</Button>
                        <Button size="small" icon={<CopyOutlined />} onClick={() => { void copyProfile(profile); }}>{t('map.profiles.copy')}</Button>
                        {!profile.isDefault ? <Button size="small" onClick={() => { void setDefaultProfile(profile); }}>{t('map.profiles.setDefault')}</Button> : null}
                        <Button size="small" danger icon={<DeleteOutlined />} onClick={() => deleteProfile(profile)}>{t('map.profiles.delete')}</Button>
                      </Space>
                    </div>
                  ))}
                </>
              )}
            </div>
          ) : null}

          {panel === 'external' ? (
            <div className="panel-stack external-drawer">
              <div className="panel-note">{t('map.external.desc')}</div>
              {!canImport ? <Alert type="warning" showIcon title={language === 'en' ? 'File import permission (WebGIS.Field.Import) is required.' : 'مجوز ورود داده (WebGIS.Field.Import) برای بارگذاری لازم است.'} /> : null}
              <input type="file" multiple accept=".zip,.shp,.shx,.dbf,.prj,.cpg,.kml,.kmz,.geojson,.json" className="visually-hidden" aria-label={t('map.external.uploadZip')} onChange={(e) => handleExternalInput(e, 'package')} ref={(el) => { zipInputRef.current = el; }} />
              <input type="file" multiple className="visually-hidden" aria-label={t('map.external.uploadGdb')} ref={(el) => { folderInputRef.current = el; if (el) { el.setAttribute('webkitdirectory', ''); el.setAttribute('directory', ''); } }} onChange={(e) => handleExternalInput(e, 'folder')} />
              <div className="external-upload-actions">
                <Button type="primary" icon={<CloudUploadOutlined />} loading={uploadingExternal} disabled={!canImport} onClick={() => zipInputRef.current?.click()}>{t('map.external.uploadZip')}</Button>
                <Button icon={<FolderOpenOutlined />} loading={uploadingExternal} disabled={!canImport} onClick={() => folderInputRef.current?.click()}>{t('map.external.uploadGdb')}</Button>
              </div>
              <div className="panel-note">{t('map.external.pkgHint')} {uploadingExternal ? <Spin size="small" /> : null}</div>
              <div className="panel-section-title">{t('map.external.title')}</div>
              {externalLayers.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('map.external.noLayers')} /> : externalLayers.map(({ pref, layer }) => {
                const visible = pref.visible !== false;
                return (
                  <div key={layer.id} className="external-card">
                    <div className="external-card-head">
                      <Checkbox checked={visible} onChange={(e) => updateExternal(layer.id, { visible: e.target.checked })} aria-label={`${t('map.external.visibility')} ${pref.title}`} />
                      <div className="external-card-title"><strong>{pref.title || layer.title}</strong><small dir="ltr">{pref.filename} · {formatDateTime(pref.createdAtUtc, language, false)}</small></div>
                      <Tag>{layer.geometryKind}</Tag>
                    </div>
                    <div className="external-card-actions">
                      <label className="color-inline">{t('map.external.color')}<input type="color" value={pref.color ?? '#0284c7'} onChange={(e) => updateExternal(layer.id, { color: e.target.value })} /></label>
                      <Button size="small" icon={<AimOutlined />} onClick={() => { updateExternal(layer.id, { visible: true }); window.setTimeout(() => fitExternalLayerById(layer.id), 80); }}>{t('map.external.zoom')}</Button>
                      <Button size="small" danger icon={<DeleteOutlined />} onClick={() => removeExternal(layer.id)}>{t('map.external.remove')}</Button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {panel === 'coords' ? (
            <div className="panel-stack coords-drawer">
              <div className="coord-live-card">
                <small>{t('map.coords.live')}</small>
                <strong dir="ltr">{liveCoords ? `${liveCoords[1].toFixed(6)} , ${liveCoords[0].toFixed(6)}` : '—'}</strong>
                <Button size="small" icon={<CopyOutlined />} disabled={!liveCoords} onClick={() => { if (liveCoords) { void navigator.clipboard?.writeText(`${liveCoords[1].toFixed(6)},${liveCoords[0].toFixed(6)}`); message.success(t('map.coords.copied')); } }}>{t('map.coords.copy')}</Button>
              </div>
              <div className="panel-section-title">{t('map.coords.sampleTable')} <Button size="small" icon={<DownloadOutlined />} onClick={() => {
                const exportRows = centerCoordRows.map((r) => ({ system: r.system, title: language === 'en' ? r.titleEn : r.titleFa, x: r.x, y: r.y }));
                const html = excelTableHtml(t('map.coords.sampleTable'), [{ key: 'system', title: 'System' }, { key: 'title', title: 'Title' }, { key: 'x', title: 'X' }, { key: 'y', title: 'Y' }], exportRows);
                downloadBlob(new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8' }), 'webgis-coordinates.xls');
                message.success(t('map.coords.exportExcel'));
              }}>{t('map.coords.exportExcel')}</Button></div>
              <Table size="small" pagination={false} rowKey="system" dataSource={centerCoordRows} columns={[
                { title: t('map.coords.from'), key: 'title', render: (_: unknown, r: typeof centerCoordRows[number]) => language === 'en' ? r.titleEn : r.titleFa },
                { title: 'X', dataIndex: 'x', key: 'x', render: (v: string) => <span dir="ltr">{v}</span> },
                { title: 'Y', dataIndex: 'y', key: 'y', render: (v: string) => <span dir="ltr">{v}</span> },
              ]} />
              <div className="panel-section-title">{t('map.coords.convert')}</div>
              <div className="form-row">
                <label>{t('map.coords.from')}<Select size="small" value={convertFrom} options={[{ value: 'wgs84', label: t('map.coords.wgs84') }, { value: 'webmercator', label: t('map.coords.webmercator') }, { value: 'utm39n', label: t('map.coords.utm39n') }]} onChange={(v) => { const prev = coordinateRows(viewCenter[0], viewCenter[1]).find((r) => r.system === convertFrom); if (prev) { setConvertX(prev.x.replace(/[^0-9.\-]/g, '')); setConvertY(prev.y.replace(/[^0-9.\-]/g, '')); } setConvertFrom(v as CoordinateSystem); }} /></label>
                <label>{t('map.coords.to')}<Select size="small" value={convertTo} options={[{ value: 'wgs84', label: t('map.coords.wgs84') }, { value: 'webmercator', label: t('map.coords.webmercator') }, { value: 'utm39n', label: t('map.coords.utm39n') }]} onChange={(v) => setConvertTo(v as CoordinateSystem)} /></label>
              </div>
              <div className="form-row">
                <label>{t('map.coords.inputX')}<Input size="small" value={convertX} onChange={(e) => setConvertX(e.target.value)} dir="ltr" /></label>
                <label>{t('map.coords.inputY')}<Input size="small" value={convertY} onChange={(e) => setConvertY(e.target.value)} dir="ltr" /></label>
              </div>
              <div className={`conversion-result${conversionOutput ? '' : ' invalid'}`}><small>{t('map.coords.output')}</small><strong dir="ltr">{conversionOutput ?? t('map.coords.invalid')}</strong></div>
              <div className="panel-note">{t('map.savedLocal')}</div>
            </div>
          ) : null}

          {panel === 'print' ? (
            <div className="panel-stack print-drawer">
              <label className="panel-field-label" htmlFor="print-title">{t('map.print.mapTitle')}</label>
              <Input id="print-title" value={printOptions.title} placeholder={t('nav.map')} onChange={(e) => setPrintOptions((p) => ({ ...p, title: e.target.value }))} />
              <label className="panel-field-label" htmlFor="print-subtitle">{t('map.print.subtitle')}</label>
              <Input id="print-subtitle" value={printOptions.subtitle} onChange={(e) => setPrintOptions((p) => ({ ...p, subtitle: e.target.value }))} />
              <label className="panel-field-label" htmlFor="print-layout">{t('map.print.layout')}</label>
              <Select id="print-layout" value={printOptions.layout} options={[{ value: 'landscape', label: t('map.print.landscape') }, { value: 'portrait', label: t('map.print.portrait') }]} onChange={(v) => setPrintOptions((p) => ({ ...p, layout: v as 'landscape' | 'portrait' }))} />
              <Checkbox checked={printOptions.includeLegend} onChange={(e) => setPrintOptions((p) => ({ ...p, includeLegend: e.target.checked }))}>{t('map.print.includeLegend')}</Checkbox>
              <Checkbox checked={printOptions.includeBasemap} onChange={(e) => setPrintOptions((p) => ({ ...p, includeBasemap: e.target.checked }))}>{t('map.print.includeBasemap')}</Checkbox>
              <Button type="primary" block icon={<PrinterOutlined />} loading={printBusy} onClick={() => { void preparePrint(); }}>{t('map.print.createPrint')}</Button>
              <Space wrap>
                <Button icon={<PrinterOutlined />} disabled={!printPreview} onClick={openPrintWindow}>{t('map.print.printNow')}</Button>
                <Button icon={<FilePdfOutlined />} onClick={downloadMapPdf}>{t('map.print.downloadPdf')}</Button>
              </Space>
              <div className="panel-note">{t('map.print.note')}</div>
            </div>
          ) : null}
        </Drawer>
      </div>

      <Modal open={detailOpen && !!identifyFeature} onCancel={() => setDetailOpen(false)} title={t('map.popup.title')} footer={<Button type="primary" onClick={() => setDetailOpen(false)}>{t('common.close')}</Button>} width={640}>
        {identifyFeature && identifyLayer ? (
          <div className="detail-modal-body">
            <div className="detail-summary">
              <span className="popup-symbol" style={{ background: styleColor({ ...(identifyLayer.style ?? {}), ...(layerPrefs[identifyLayer.id]?.style ?? {}) }) }} />
              <div><strong dir="ltr">{identifyFeature.properties.businessCode}</strong><small>{identifyLayer.title} · {identifyType?.title ?? identifyFeature.properties.typeCode}</small></div>
            </div>
            <Table size="small" pagination={false} rowKey="key" dataSource={[
              { key: 'layer', label: t('common.layer'), value: identifyLayer.title },
              { key: 'type', label: t('common.type'), value: identifyType?.title ?? identifyFeature.properties.typeCode },
              { key: 'area', label: t('common.area'), value: identifyFeature.properties.areaTitle ?? '—' },
              { key: 'state', label: t('common.status'), value: identifyFeature.properties.state },
              { key: 'geometry', label: t('map.popup.geometry'), value: identifyFeature.geometry?.type ?? '—' },
              ...Object.entries(identifyFeature.properties.attrs ?? {}).map(([key, value]) => {
                const field = identifyType?.schema?.fields.find((f) => f.key === key);
                const display = field?.enumValues?.find((v) => v.code === value)?.title ?? (typeof value === 'boolean' ? (value ? t('common.yes') : t('common.no')) : typeof value === 'object' ? JSON.stringify(value) : String(value));
                return { key: `attr-${key}`, label: `${field?.title ?? key}${field?.unit ? ` (${field.unit})` : ''}`, value: display };
              }),
            ]} columns={[{ title: t('common.field'), dataIndex: 'label', key: 'label', width: 200 }, { title: t('common.value'), dataIndex: 'value', key: 'value', render: (v: string) => <span>{v}</span> }]} />
          </div>
        ) : null}
      </Modal>

      <Modal open={saveProfileOpen} onCancel={() => setSaveProfileOpen(false)} title={t('map.profiles.saveAs')} okText={t('common.save')} cancelText={t('common.cancel')} confirmLoading={savingProfile} onOk={() => { void saveProfileNow(); }}>
        <p className="panel-note">{t('map.profiles.savedIncludes')}</p>
        <label className="panel-field-label" htmlFor="profile-name-input">{t('map.profiles.name')}</label>
        <Input id="profile-name-input" value={saveProfileName} maxLength={200} onChange={(e) => setSaveProfileName(e.target.value)} onPressEnter={() => { void saveProfileNow(); }} autoFocus />
      </Modal>

      <Modal open={printPreviewOpen} onCancel={() => setPrintPreviewOpen(false)} width={980} title={t('map.print.preview')} footer={[
        <Button key="close" onClick={() => setPrintPreviewOpen(false)}>{t('common.close')}</Button>,
        <Button key="pdf" icon={<FilePdfOutlined />} onClick={downloadMapPdf}>{t('map.print.downloadPdf')}</Button>,
        <Button key="print" type="primary" icon={<PrinterOutlined />} onClick={openPrintWindow}>{t('map.print.printNow')}</Button>,
      ]}>
        {printPreview ? (
          <div className={`print-sheet-preview layout-${printPreview.layout}`} dir={language === 'en' ? 'ltr' : 'rtl'}>
            <div className="print-head"><div><h2>{printPreview.title}</h2><p>{printPreview.subtitle}</p></div><small>{printPreview.generatedAt}<br />{printPreview.attribution}</small></div>
            <img src={printPreview.imageUrl} alt={t('map.print.preview')} />
            {printPreview.basemapOmitted ? <Alert type="info" showIcon title={t('map.print.basemapOmitted')} /> : null}
            <div className="print-foot">
              <div><strong>{t('map.layers.legend')}:</strong><div className="print-legend">{printPreview.legend.map((item) => <span key={item.title}><i style={{ background: item.color }} />{item.title}</span>)}</div></div>
              <div className="print-meta"><span className="north-arrow">▲<small>{t('map.print.north')}</small></span><span><strong>{t('map.print.scale')}</strong><br /><span dir="ltr">{printPreview.scaleText}</span></span></div>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
