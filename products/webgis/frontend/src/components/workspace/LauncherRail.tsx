import type { ReactNode } from 'react';
import { Tooltip } from 'antd';
import {
  AccountBookOutlined, AlertOutlined, ApartmentOutlined, AppstoreOutlined, AimOutlined, BarChartOutlined, BgColorsOutlined, CalendarOutlined,
  CloudDownloadOutlined, CompassOutlined, DashboardOutlined, DiffOutlined, EnvironmentOutlined, ExportOutlined, FileDoneOutlined,
  ImportOutlined, FileSearchOutlined, GlobalOutlined, HistoryOutlined, LineChartOutlined, MobileOutlined, NodeIndexOutlined,
  PrinterOutlined, ProjectOutlined, SearchOutlined, SettingOutlined, TagOutlined, ThunderboltOutlined, WarningOutlined,
} from '@ant-design/icons';
import { useWorkspaceStore, type ToolKey } from '../../workspace/workspaceStore';

interface ToolDef { key: ToolKey; label: string; icon: ReactNode; hint?: string }
const PM_TOOLS: ToolDef[] = [
  { key: 'workbench', label: 'کارتابل بازدید آزمایشی', icon: <CalendarOutlined />, hint: 'برنامه‌ها، گردش کار و بازدید پایه‌ها' },
  { key: 'disaReport', label: 'گزارش معایب خط', icon: <AlertOutlined />, hint: 'معایب، عملیات و کالاهای خطوط' },
  { key: 'disaReportPost', label: 'گزارش معایب پست', icon: <WarningOutlined />, hint: 'معایب تجهیزات پست' },
  { key: 'tree', label: 'ساختار درختی', icon: <ApartmentOutlined />, hint: 'شبکه، امور، خطوط، پست‌ها و تجهیزات' },
  { key: 'serviceCollection', label: 'مجموعه برنامه‌ها', icon: <ProjectOutlined />, hint: 'مجموعه سرویس و بازدید' },
  { key: 'tracking', label: 'مشاهده مسیر کاربر', icon: <AimOutlined />, hint: 'ردیابی میدانی اکیپ‌ها' },
  { key: 'mobileImport', label: 'ورود اطلاعات از موبایل', icon: <CloudDownloadOutlined />, hint: 'بارگذاری و اعمال داده میدانی' },
  { key: 'mobileHistory', label: 'تاریخچه ورود و خروج موبایل', icon: <HistoryOutlined />, hint: 'وضعیت تبادل داده' },
  { key: 'invoice', label: 'صورت وضعیت تجمعی', icon: <AccountBookOutlined />, hint: 'مالی، امتیاز و گردش تایید' },
  { key: 'updateGis', label: 'بررسی تغییرات اطلاعات پایه', icon: <DiffOutlined />, hint: 'تایید یا رد تغییرات GIS' },
  { key: 'reportsV2', label: 'گزارشات تحلیلی', icon: <BarChartOutlined />, hint: 'داشبوردهای مدیریتی' },
  { key: 'incident', label: 'گزارش حادثه', icon: <ThunderboltOutlined />, hint: 'ثبت، بررسی و چاپ حوادث' },
  { key: 'serviceReport', label: 'گزارش وضعیت سرویس و تست پست', icon: <FileDoneOutlined />, hint: 'آمادگی پست و بی‌ها' },
  { key: 'defectiveness', label: 'گزارش نواقص', icon: <FileSearchOutlined />, hint: 'گزارش تجمیعی نواقص' },
  { key: 'exportMobile', label: 'خروجی به موبایل', icon: <MobileOutlined />, hint: 'بسته داده میدانی' },
];
const SAMA_TOOLS: ToolDef[] = [
  { key: 'layers', label: 'لایه‌ها', icon: <AppstoreOutlined />, hint: 'امور، لایه‌ها، شفافیت و جدول اطلاعات' },
  { key: 'print', label: 'چاپ', icon: <PrinterOutlined />, hint: 'چاپ و خروجی نقشه' },
  { key: 'measurement', label: 'اندازه‌گیری', icon: <CompassOutlined />, hint: 'فاصله، مساحت و مکان' },
  { key: 'symbology', label: 'نقشه موضوعی', icon: <LineChartOutlined />, hint: 'نمایش موضوعی بر اساس فیلد' },
  { key: 'tooltip', label: 'تولتیپ', icon: <InfoOutlinedSafe />, hint: 'فیلدهای تولتیپ شناور' },
  { key: 'labeling', label: 'برچسب‌گذاری', icon: <TagOutlined />, hint: 'برچسب روی عارضه' },
  { key: 'search', label: 'جست‌وجو', icon: <SearchOutlined />, hint: 'جست‌وجوی ساده و پیشرفته' },
  { key: 'spatialEntry', label: 'درج مکانی (ورود اطلاعات)', icon: <NodeIndexOutlined />, hint: 'ترسیم نقطه، خط، چندضلعی و ویرایش پیش‌نویس‌ها' },
  { key: 'external', label: 'گرافیک‌های خارجی', icon: <ImportOutlined />, hint: 'Shapefile، ZIP و GDB' },
  { key: 'reports', label: 'گزارشات', icon: <BarChartOutlined />, hint: 'گزارش‌ساز سازمانی' },
  { key: 'profiles', label: 'پروفایل نقشه', icon: <DashboardOutlined />, hint: 'ذخیره و بازیابی نما' },
  { key: 'basemap', label: 'نقشه‌های پایه', icon: <GlobalOutlined />, hint: 'نقشه پایه آنلاین و سازمانی' },
];

function InfoOutlinedSafe() {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" strokeLinecap="round" /></svg>;
}

export default function LauncherRail() {
  const { launcherGroup, activeTool, toggleGroup, closeGroup, openTool } = useWorkspaceStore();
  const group = launcherGroup === 'pm' ? { key: 'pm' as const, title: 'سامانه تعمیرات و نگهداری پیشگیرانه', sub: 'پایش', tools: PM_TOOLS, accent: 'amber' }
    : launcherGroup === 'sama' ? { key: 'sama' as const, title: 'سامانه عمومی نیما نت', sub: 'WebGIS', tools: SAMA_TOOLS, accent: 'teal' } : null;

  return (
    <aside className="ws-launcher" aria-label="منوی ابزارها">
      <div className="ws-launcher-brand" title="شرکت انتقال دانش صنعت انرژی برق">
        <svg viewBox="0 0 36 36" width="34" height="34" aria-hidden="true">
          <rect x="1" y="1" width="34" height="34" rx="11" fill="rgba(255,255,255,.08)" stroke="rgba(255,255,255,.2)" />
          <path d="M19.5 5 9 19h7.2L14.5 31 27 15.8h-7.6L19.5 5Z" fill="#F6C568" />
        </svg>
        <span>سما</span>
      </div>
      <div className="ws-launcher-groups">
        <Tooltip title="سامانه عمومی نیما نت (WebGIS)" placement="left">
          <button type="button" className={`ws-group-btn group-sama${launcherGroup === 'sama' ? ' open' : ''}`} aria-expanded={launcherGroup === 'sama'} aria-label="سامانه سما" onClick={() => toggleGroup('sama')}>
            <span className="ws-group-icon"><EnvironmentOutlined /></span>
            <span className="ws-group-label">سما</span>
            <span className="ws-group-caption">GIS</span>
          </button>
        </Tooltip>
      </div>
      <div className="ws-launcher-foot">
        <Tooltip title="تنظیمات سامانه" placement="left">
          <a className="ws-rail-link" href="/app/settings" aria-label="تنظیمات سامانه"><SettingOutlined /></a>
        </Tooltip>
        <Tooltip title="راهنما و مستندات" placement="left">
          <a className="ws-rail-link" href="/app/help" aria-label="راهنما و مستندات"><FileSearchOutlined /></a>
        </Tooltip>
      </div>

      {group ? (
        <>
          <button type="button" className="ws-flyout-scrim" aria-label="بستن منو" onClick={closeGroup} />
          <div className={`ws-flyout accent-${group.accent}`} role="menu" aria-label={group.title}>
            <header className="ws-flyout-head">
              <div>
                <small>{group.sub}</small>
                <h2>{group.title}</h2>
              </div>
              <span className="ws-flyout-badge">{group.tools.length} ابزار</span>
            </header>
            <div className="ws-flyout-tools">
              {group.tools.map((tool) => (
                <button
                  key={tool.key} type="button" role="menuitem" className={`ws-flyout-item${activeTool === tool.key ? ' active' : ''}`}
                  onClick={() => openTool(tool.key)}
                >
                  <span className="ws-tool-icon">{tool.icon}</span>
                  <span className="ws-tool-text"><strong>{tool.label}</strong><small>{tool.hint}</small></span>
                  <span className="ws-tool-arrow"><ExportOutlined rotate={180} /></span>
                </button>
              ))}
            </div>
            <footer className="ws-flyout-foot">
              <span className="pulse-dot" /> تمامی ابزارها بر پایه داده‌های سازمانی و بدون وابستگی به محصولات پولی
            </footer>
          </div>
        </>
      ) : null}
    </aside>
  );
}
