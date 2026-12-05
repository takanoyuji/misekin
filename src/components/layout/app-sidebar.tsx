"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Separator from "@radix-ui/react-separator";
import {
  LayoutDashboard,
  Clock,
  Users,
  Store,
  FileEdit,
  Lock,
  Download,
  Key,
  Shield,
  Settings,
  HelpCircle,
  Menu,
  X,
  Bell,
  Wallet,
  CalendarDays,
  ShieldCheck,
  NotebookPen,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
}

/** 管理者(OWNER / ADMIN)向けメニュー。staffTerm は業態版によって変わる */
const buildAdminNavItems = (
  staffTerm: string,
  showDailyReports = false,
  shiftsLabel = "シフト管理"
): NavItem[] => [
  { label: "ホーム", href: "/dashboard", icon: LayoutDashboard },
  { label: "勤怠管理", href: "/attendance", icon: Clock },
  ...(showDailyReports
    ? [{ label: "日報", href: "/daily-reports", icon: NotebookPen }]
    : []),
  { label: shiftsLabel, href: "/shifts", icon: CalendarDays },
  { label: staffTerm, href: "/staff", icon: Users },
  { label: "店舗", href: "/stores", icon: Store },
  { label: "修正申請", href: "/correction-requests", icon: FileEdit },
  { label: "交通費申請", href: "/transportation-requests", icon: Wallet },
  { label: "締め処理", href: "/closing", icon: Lock },
  { label: "CSVエクスポート", href: "/export", icon: Download },
  { label: "APIキー", href: "/api-keys", icon: Key },
  { label: "監査ログ", href: "/audit-logs", icon: Shield },
];

/** OWNER のみに表示する管理メニュー */
const ownerNavItem: NavItem = {
  label: "管理者・権限",
  href: "/admins",
  icon: ShieldCheck,
};

/** スタッフ本人(MEMBER)向けメニュー。管理機能は表示しない */
const buildMemberNavItems = (myShiftsLabel = "シフト希望"): NavItem[] => [
  { label: "ホーム", href: "/dashboard", icon: LayoutDashboard },
  { label: "自分の勤怠", href: "/my-attendance", icon: Clock },
  { label: myShiftsLabel, href: "/my-shifts", icon: CalendarDays },
  { label: "修正申請", href: "/my-correction-requests", icon: FileEdit },
  { label: "担当店舗", href: "/my-stores", icon: Store },
  { label: "通知", href: "/notifications", icon: Bell },
];

const secondaryNavItems: NavItem[] = [
  { label: "アカウント設定", href: "/account", icon: Settings },
  { label: "使い方・ヘルプ", href: "/help", icon: HelpCircle },
];

interface NavLinkProps {
  item: NavItem;
  pathname: string;
  onClick?: () => void;
}

function NavLink({ item, pathname, onClick }: NavLinkProps) {
  const isActive =
    item.href === "/dashboard"
      ? pathname === "/dashboard"
      : pathname.startsWith(item.href);
  const Icon = item.icon;

  return (
    <Link
      href={item.href}
      onClick={onClick}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
        isActive
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      {item.label}
    </Link>
  );
}

interface SidebarContentProps {
  pathname: string;
  isMember: boolean;
  isOwner: boolean;
  staffTerm: string;
  showDailyReports: boolean;
  timeBasedShiftsOnly: boolean;
  onNavClick?: () => void;
}

function SidebarContent({
  pathname,
  isMember,
  isOwner,
  staffTerm,
  showDailyReports,
  timeBasedShiftsOnly,
  onNavClick,
}: SidebarContentProps) {
  // 時刻で組む店（星狼）だけを見る人には「シフト」の言葉を出さない（業務委託のため）
  const adminNavItems = buildAdminNavItems(
    staffTerm,
    showDailyReports,
    timeBasedShiftsOnly ? "出演予定" : "シフト管理"
  );
  const navItems = isMember
    ? buildMemberNavItems(timeBasedShiftsOnly ? "入れる時間" : "シフト希望")
    : isOwner
      ? [...adminNavItems, ownerNavItem]
      : adminNavItems;

  return (
    <div className="flex h-full flex-col gap-1 overflow-y-auto px-3 py-4">
      <nav aria-label="メインナビゲーション" className="flex flex-col gap-0.5">
        {navItems.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            pathname={pathname}
            onClick={onNavClick}
          />
        ))}
      </nav>

      <Separator.Root
        className="my-2 h-px bg-sidebar-border"
        aria-hidden="true"
      />

      <nav aria-label="サブナビゲーション" className="flex flex-col gap-0.5">
        {secondaryNavItems.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            pathname={pathname}
            onClick={onNavClick}
          />
        ))}
      </nav>
    </div>
  );
}

interface AppSidebarProps {
  /** MEMBER は管理メニューを表示しない */
  isMember?: boolean;
  /** OWNER のみ「管理者・権限」メニューを表示する */
  isOwner?: boolean;
  /** 業態版による呼び方（キャスト / スタッフ） */
  staffTerm?: string;
  showDailyReports?: boolean;
  /** 見られる店がすべて「時刻で組む出演予定」の店か（Store.timeBasedShifts） */
  timeBasedShiftsOnly?: boolean;
}

export function AppSidebar({
  isMember = false,
  isOwner = false,
  staffTerm = "スタッフ",
  showDailyReports = false,
  timeBasedShiftsOnly = false,
}: AppSidebarProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <>
      {/* デスクトップサイドバー (PC: 240px固定) */}
      <aside
        className="hidden w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex"
        aria-label="サイドバー"
      >
        <SidebarContent
          staffTerm={staffTerm}
          showDailyReports={showDailyReports}
          timeBasedShiftsOnly={timeBasedShiftsOnly}
          pathname={pathname}
          isMember={isMember}
          isOwner={isOwner}
        />
      </aside>

      {/* モバイルサイドバー (Sheet) */}
      <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        {/*
          実際に操作するボタンはヘッダー側 (AppHeader) の1つだけ。
          こちらは Radix にトリガーを認識させるための隠し要素で、
          ヘッダーのボタンから click() 経由で開かれる。
          表示するとハンバーガーが2つ並んでしまうため非表示にする。
        */}
        <Dialog.Trigger asChild>
          <button
            id="mobile-sidebar-trigger"
            tabIndex={-1}
            aria-hidden="true"
            className="hidden"
          >
            <Menu className="size-5" aria-hidden="true" />
          </button>
        </Dialog.Trigger>

        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
          <Dialog.Content
            aria-label="ナビゲーションメニュー"
            className={cn(
              "fixed inset-y-0 left-0 z-50 w-72 bg-sidebar shadow-xl",
              "data-[state=open]:animate-in data-[state=open]:slide-in-from-left",
              "data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left",
              "focus:outline-none"
            )}
          >
            <div className="flex h-14 items-center justify-between border-b border-sidebar-border px-4">
              <span className="text-base font-semibold">みせ勤</span>
              <Dialog.Close
                aria-label="メニューを閉じる"
                className="inline-flex items-center justify-center rounded-md p-1.5 text-foreground/70 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-4" aria-hidden="true" />
              </Dialog.Close>
            </div>
            <SidebarContent
              staffTerm={staffTerm}
              showDailyReports={showDailyReports}
          timeBasedShiftsOnly={timeBasedShiftsOnly}
              pathname={pathname}
              isMember={isMember}
              isOwner={isOwner}
              onNavClick={() => setMobileOpen(false)}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
