import type { IconName } from "@/components/Icon";

export type NavItem = {
  href: string;
  label: string; // full name (app bar, tooltips, palette)
  short: string; // nav rail caption — keep to ~5 characters
  code: string; // English eyebrow shown in tool headers
  icon: IconName;
  desc: string;
};
export type NavSection = { title: string; items: NavItem[] };

export const NAV: NavSection[] = [
  {
    title: "시작",
    items: [
      {
        href: "/",
        label: "홈",
        short: "홈",
        code: "HOME",
        icon: "Home",
        desc: "도구 모음, 작업 현황, 최근 작업",
      },
    ],
  },
  {
    title: "생성",
    items: [
      {
        href: "/generate",
        label: "텍스트 → 이미지",
        short: "텍스트",
        code: "TEXT → IMAGE",
        icon: "Sparkles",
        desc: "설계 의도를 글로 적으면 투시도·조감도·스케치로 시각화",
      },
      {
        href: "/scene3d",
        label: "3D 모델 → 이미지",
        short: "3D 모델",
        code: "3D → IMAGE",
        icon: "CubeOpen",
        desc: "3D 모델을 불러와 앵글을 잡고 그 구도 그대로 실사 이미지 생성",
      },
      {
        href: "/control",
        label: "구조 제어 렌더",
        short: "구조 제어",
        code: "STRUCTURE CONTROL",
        icon: "Layers",
        desc: "Canny·라인아트·뎁스·스케치로 형태를 고정한 채 렌더링",
      },
    ],
  },
  {
    title: "편집",
    items: [
      {
        href: "/inpaint",
        label: "마스킹 편집",
        short: "마스킹",
        code: "INPAINT · MASK",
        icon: "Brush",
        desc: "브러시로 칠한 영역만 다시 그리기 — 제거·교체·추가",
      },
      {
        href: "/transform",
        label: "이미지 변환",
        short: "변환",
        code: "IMAGE → IMAGE",
        icon: "Swatch",
        desc: "시간대·계절·재질·표현 방식을 프리셋으로 변경",
      },
      {
        href: "/entourage",
        label: "엔투라지 배치",
        short: "점경",
        code: "ENTOURAGE",
        icon: "Users",
        desc: "바닥을 클릭하면 그 자리 원근에 맞는 크기로 사람·나무·차를 그려 넣기",
      },
      {
        href: "/layers",
        label: "레이어 분해",
        short: "레이어",
        code: "LAYERS → PSD",
        icon: "Stack",
        desc: "렌더를 하늘·배경·건물·조경·사람/차 레이어로 나눠 PSD로 저장",
      },
    ],
  },
  {
    title: "분석",
    items: [
      {
        href: "/describe",
        label: "이미지 → 텍스트",
        short: "분석",
        code: "IMAGE → TEXT",
        icon: "DocText",
        desc: "양식·재료·구도를 분석하고 재생성용 프롬프트 추출",
      },
    ],
  },
  {
    title: "보관",
    items: [
      {
        href: "/gallery",
        label: "갤러리",
        short: "갤러리",
        code: "GALLERY",
        icon: "Grid",
        desc: "생성 기록 — 이 PC에 자동 저장",
      },
    ],
  },
  {
    title: "시스템",
    items: [
      {
        href: "/settings",
        label: "설정",
        short: "설정",
        code: "SETTINGS",
        icon: "Cog",
        desc: "AI 구독 연결·모델, 화면 테마, 단축키",
      },
    ],
  },
];

export const NAV_ITEMS = NAV.flatMap((s) => s.items);

// Ctrl+1…9 follow the rail order.
export function shortcutFor(href: string): string | undefined {
  const i = NAV_ITEMS.findIndex((it) => it.href === href);
  return i >= 0 && i < 9 ? String(i + 1) : undefined;
}

export function navItem(href: string): NavItem | undefined {
  return NAV_ITEMS.find((it) => it.href === href);
}

export function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
