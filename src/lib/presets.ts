// Shared option catalogs. The UI renders `label` (Korean); the server turns
// the selected ids back into `prompt` fragments (English, which image models
// follow more reliably). Ids are what travels over the wire, so keep them
// stable — renaming one breaks saved history metadata.

export type Preset = { id: string; label: string; prompt: string };

function ids<T extends readonly Preset[]>(list: T): [string, ...string[]] {
  return list.map((p) => p.id) as [string, ...string[]];
}

function typedIds<T extends readonly Preset[]>(list: T): [T[number]["id"], ...T[number]["id"][]] {
  return list.map((p) => p.id) as [T[number]["id"], ...T[number]["id"][]];
}

export function findPreset(list: readonly Preset[], id: string | undefined): Preset | undefined {
  return id ? list.find((p) => p.id === id) : undefined;
}

export const ASPECT_RATIOS = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const QUALITY_IDS = ["draft", "standard", "high"] as const;
export type Quality = (typeof QUALITY_IDS)[number];
export const QUALITIES: readonly { id: Quality; label: string }[] = [
  { id: "draft", label: "초안" },
  { id: "standard", label: "표준" },
  { id: "high", label: "고품질" },
];

export const BUILDING_TYPES = [
  { id: "house", label: "단독주택", prompt: "a contemporary single-family house" },
  { id: "apartment", label: "공동주택", prompt: "a mid-rise residential apartment building" },
  { id: "office", label: "오피스", prompt: "a corporate office building" },
  {
    id: "cafe",
    label: "카페·상업",
    prompt: "a small commercial building with a ground-floor cafe",
  },
  { id: "museum", label: "미술관·문화", prompt: "a cultural building such as a museum or gallery" },
  { id: "library", label: "도서관·교육", prompt: "a public library and education facility" },
  { id: "hotel", label: "호텔·리조트", prompt: "a boutique hotel and resort" },
  { id: "pavilion", label: "파빌리온", prompt: "a lightweight temporary pavilion" },
  { id: "church", label: "종교시설", prompt: "a contemplative chapel" },
  { id: "tower", label: "고층 복합", prompt: "a mixed-use high-rise tower" },
] as const satisfies readonly Preset[];

export const VIEWS = [
  {
    id: "exterior",
    label: "외관 투시도",
    prompt:
      "eye-level exterior perspective, two-point perspective with vertical lines kept vertical",
  },
  { id: "aerial", label: "조감도", prompt: "aerial bird's-eye view showing the site context" },
  {
    id: "interior",
    label: "실내 투시도",
    prompt: "interior perspective, wide-angle architectural interior photography",
  },
  { id: "elevation", label: "입면도", prompt: "orthographic front elevation, no perspective" },
  {
    id: "section",
    label: "단면 투시도",
    prompt: "sectional perspective cutting through the building revealing interior spaces",
  },
  {
    id: "isometric",
    label: "아이소메트릭",
    prompt: "isometric axonometric view on a clean background",
  },
  {
    id: "sketch",
    label: "컨셉 스케치",
    prompt: "loose hand-drawn architectural concept sketch with ink lines and light marker wash",
  },
  {
    id: "model",
    label: "건축 모형",
    prompt: "photograph of a physical architectural scale model made of white card and wood",
  },
] as const satisfies readonly Preset[];

export const STYLES = [
  {
    id: "modern",
    label: "모더니즘",
    prompt: "modernist architecture, clean volumes, flat roofs, ribbon windows",
  },
  {
    id: "minimal",
    label: "미니멀리즘",
    prompt: "minimalist architecture, pure forms, restrained palette",
  },
  {
    id: "brutalism",
    label: "브루탈리즘",
    prompt: "brutalist architecture, monolithic board-formed concrete",
  },
  {
    id: "parametric",
    label: "파라메트릭",
    prompt: "parametric architecture, fluid curvilinear facade, computational patterning",
  },
  {
    id: "scandinavian",
    label: "북유럽",
    prompt: "Scandinavian architecture, light timber, pitched roofs, warm minimalism",
  },
  {
    id: "hanok",
    label: "현대 한옥",
    prompt:
      "contemporary Korean hanok architecture, curved tiled roofs, exposed timber frame, courtyard",
  },
  {
    id: "japanese",
    label: "일본 미니멀",
    prompt: "Japanese minimalism, wabi-sabi materials, deep eaves, engawa",
  },
  {
    id: "biophilic",
    label: "바이오필릭",
    prompt: "biophilic design, green terraces, planted facades, natural materials",
  },
  {
    id: "industrial",
    label: "인더스트리얼",
    prompt: "industrial style, steel frame, exposed brick, large factory windows",
  },
  {
    id: "deconstructivism",
    label: "해체주의",
    prompt: "deconstructivist architecture, fragmented angular volumes",
  },
] as const satisfies readonly Preset[];

export const LIGHTINGS = [
  { id: "day", label: "맑은 낮", prompt: "bright clear daylight, soft blue sky" },
  {
    id: "golden",
    label: "골든아워",
    prompt: "golden hour, warm low sun, long soft shadows",
  },
  {
    id: "blue",
    label: "블루아워",
    prompt: "blue hour dusk, warm interior lights glowing through the glazing",
  },
  { id: "night", label: "야경", prompt: "night scene, dramatic architectural lighting" },
  { id: "overcast", label: "흐린 날", prompt: "overcast diffuse light, soft shadows, moody" },
] as const satisfies readonly Preset[];

// --- Image transform (img2img) presets, grouped. One pick per group. ---

export const TRANSFORM_GROUPS = [
  {
    id: "time",
    label: "시간대",
    presets: [
      { id: "day", label: "낮", prompt: "change the time of day to bright midday sun" },
      {
        id: "sunset",
        label: "석양",
        prompt: "change the time of day to sunset with warm orange light",
      },
      {
        id: "night",
        label: "야경",
        prompt: "change the scene to night with interior lights on and artificial facade lighting",
      },
    ],
  },
  {
    id: "season",
    label: "계절·날씨",
    presets: [
      { id: "spring", label: "봄", prompt: "make it spring with fresh green foliage and blossoms" },
      { id: "summer", label: "여름", prompt: "make it lush summer with dense green vegetation" },
      { id: "autumn", label: "가을", prompt: "make it autumn with red and orange foliage" },
      {
        id: "winter",
        label: "겨울(눈)",
        prompt: "make it winter with fresh snow on the ground and roofs",
      },
      { id: "rain", label: "비", prompt: "make it a rainy day with wet reflective surfaces" },
      { id: "fog", label: "안개", prompt: "add soft morning fog for atmosphere" },
    ],
  },
  {
    id: "material",
    label: "재질",
    presets: [
      { id: "concrete", label: "노출콘크리트", prompt: "change the facade to exposed concrete" },
      { id: "timber", label: "목재 루버", prompt: "change the facade to vertical timber cladding" },
      { id: "brick", label: "벽돌", prompt: "change the facade to red brick masonry" },
      {
        id: "glass",
        label: "유리 커튼월",
        prompt: "change the facade to a glass curtain wall",
      },
      { id: "stucco", label: "화이트 스타코", prompt: "change the facade to smooth white stucco" },
      { id: "corten", label: "코르텐강", prompt: "change the facade to weathered corten steel" },
    ],
  },
  {
    id: "render",
    label: "표현 방식",
    presets: [
      {
        id: "photoreal",
        label: "실사 렌더",
        prompt:
          "turn this into a photorealistic architectural render with realistic materials and lighting",
      },
      {
        id: "whitemodel",
        label: "화이트 모형",
        prompt: "turn this into a white physical scale model photograph",
      },
      { id: "clay", label: "클레이 렌더", prompt: "turn this into a matte clay render" },
      {
        id: "watercolor",
        label: "수채화",
        prompt: "turn this into an architectural watercolor illustration",
      },
      {
        id: "pencil",
        label: "연필 스케치",
        prompt: "turn this into a hand-drawn pencil architectural sketch",
      },
      {
        id: "plan3d",
        label: "평면도→3D",
        prompt:
          "turn this 2D floor plan into a 3D isometric cutaway with furniture, keeping the exact wall layout",
      },
    ],
  },
  {
    id: "context",
    label: "주변 환경",
    presets: [
      {
        id: "landscape",
        label: "조경 추가",
        prompt: "add mature trees, planting and landscaping around the building",
      },
      {
        id: "people",
        label: "사람·활기",
        prompt: "add a few people and everyday life to give scale",
      },
      { id: "urban", label: "도심", prompt: "place the building in a dense urban street context" },
      {
        id: "nature",
        label: "자연",
        prompt: "place the building in a natural forest and hillside setting",
      },
    ],
  },
  {
    id: "camera",
    label: "카메라 이동 (실험적)",
    presets: [
      {
        id: "orbit-left",
        label: "왼쪽으로 45°",
        prompt: "move the viewpoint about 45° to the left around the building",
      },
      {
        id: "orbit-right",
        label: "오른쪽으로 45°",
        prompt: "move the viewpoint about 45° to the right around the building",
      },
      {
        id: "lower",
        label: "낮은 시점",
        prompt: "lower the camera to a low eye-level view looking slightly up",
      },
      {
        id: "higher",
        label: "높은 시점",
        prompt: "raise the camera to an elevated drone view looking down",
      },
      {
        id: "closer",
        label: "다가가기",
        prompt: "move closer and frame an architectural detail",
      },
      {
        id: "wider",
        label: "물러나기",
        prompt: "step back to show the whole building with its surroundings",
      },
      {
        id: "frontal",
        label: "정면으로",
        prompt:
          "move to a frontal one-point view facing the main facade; side faces turn away and keep their own windows and doors",
      },
      {
        id: "straighten",
        label: "수직 보정",
        prompt:
          "correct the perspective so vertical lines are perfectly vertical, keeping the same viewpoint, corner and framing",
      },
    ],
  },
] as const satisfies readonly { id: string; label: string; presets: readonly Preset[] }[];

// --- Camera & composition axes ---

export const CAMERA_PROJECTIONS = [
  {
    id: "one-point",
    label: "1점 투시",
    prompt: "one-point perspective, frontal, a single central vanishing point",
  },
  {
    id: "two-point",
    label: "2점 투시",
    prompt: "two-point perspective with two vanishing points on the horizon",
  },
  {
    id: "three-point",
    label: "3점 투시",
    prompt: "three-point perspective with converging verticals, dramatic",
  },
  {
    id: "isometric",
    label: "아이소메트릭",
    prompt:
      "isometric axonometric projection, parallel lines, no vanishing points, no horizon line, clean 30°/30° architectural axonometric diagram",
  },
  {
    id: "orthographic",
    label: "정사영",
    prompt: "orthographic projection like an elevation drawing, no perspective",
  },
] as const satisfies readonly Preset[];

export const CAMERA_HEIGHTS = [
  {
    id: "worm",
    label: "지면 가까이",
    prompt: "worm's-eye view from just above the ground (about 0.3 m), looking slightly up",
  },
  {
    id: "eye",
    label: "아이레벨",
    prompt: "eye-level view from a standing person's height (about 1.6 m)",
  },
  {
    id: "elevated",
    label: "2층 높이",
    prompt: "slightly elevated view from about second-floor height (about 6 m)",
  },
  {
    id: "drone",
    label: "드론 저고도",
    prompt: "low drone view from about 30 m, looking down at a moderate angle",
  },
  {
    id: "aerial",
    label: "조감",
    prompt:
      "high aerial bird's-eye view from about 150 m showing the site context, looking steeply down at the roof and surrounding landscape",
  },
  {
    id: "top",
    label: "탑다운",
    prompt: "top-down view looking straight down",
  },
] as const satisfies readonly Preset[];

export const CAMERA_AZIMUTHS = [
  { id: "front", label: "정면", prompt: "facing the main facade head-on" },
  {
    id: "front-right",
    label: "정면 우 45°",
    prompt: "from the front-right corner at about 45°, showing the main facade and the right side",
  },
  { id: "right", label: "우측면", prompt: "from the right side, facing the right facade" },
  {
    id: "back-right",
    label: "배면 우 45°",
    prompt:
      "from the back-right corner at about 45°, showing the rear and the right side (seen from behind the building; the main front facade and front deck face away from the camera)",
  },
  {
    id: "back",
    label: "배면",
    prompt:
      "facing the rear facade head-on from behind the building (the main front facade and front deck face away from the camera)",
  },
  {
    id: "back-left",
    label: "배면 좌 45°",
    prompt:
      "from the back-left corner at about 45°, showing the rear and the left side (seen from behind the building; the main front facade and front courtyard/deck face away from the camera)",
  },
  { id: "left", label: "좌측면", prompt: "from the left side, facing the left facade" },
  {
    id: "front-left",
    label: "정면 좌 45°",
    prompt: "from the front-left corner at about 45°, showing the main facade and the left side",
  },
] as const satisfies readonly Preset[];

export const CAMERA_LENSES = [
  { id: "ultra-wide", label: "17mm 초광각", prompt: "17 mm ultra-wide lens, strong perspective" },
  { id: "wide", label: "24mm 광각", prompt: "24 mm wide-angle lens" },
  { id: "normal", label: "35mm", prompt: "35 mm lens, natural perspective" },
  { id: "standard", label: "50mm", prompt: "50 mm lens, minimal distortion" },
  {
    id: "tele",
    label: "85mm 망원",
    prompt: "85 mm telephoto lens, compressed perspective, flattened depth",
  },
] as const satisfies readonly Preset[];

export const CAMERA_DISTANCES = [
  {
    id: "detail",
    label: "디테일",
    prompt:
      "close-up on an architectural detail, the building partially cropped so its left and right edges extend beyond the frame (do not show the whole building width)",
  },
  {
    id: "full",
    label: "건물 전체",
    prompt: "the whole building fits in the frame with a small margin",
  },
  {
    id: "context",
    label: "주변 포함",
    prompt: "the building within its surroundings, occupying about a third of the frame",
  },
] as const satisfies readonly Preset[];

export const CAMERA_COMPOSITIONS = [
  { id: "center", label: "중앙 대칭", prompt: "symmetrical, centered composition" },
  {
    id: "thirds",
    label: "삼분할",
    prompt: "rule-of-thirds composition with the building off-center",
  },
  {
    id: "leading",
    label: "리딩라인",
    prompt: "leading lines (path, road or edge) drawing the eye to the entrance",
  },
  {
    id: "framed",
    label: "전경 프레이밍",
    prompt: "foreground framing by trees, eaves or an opening",
  },
  {
    id: "minimal",
    label: "여백 강조",
    prompt:
      "minimal composition with generous negative space, placing the small building in the lower third of the frame with vast open sky in the upper two-thirds",
  },
] as const satisfies readonly Preset[];

export const CAMERA_VERTICALS = [
  {
    id: "corrected",
    label: "수직 보정",
    prompt: "vertical lines kept perfectly vertical (perspective-corrected, tilt-shift)",
  },
  {
    id: "natural",
    label: "자연 수렴",
    prompt: "natural converging verticals as seen by the camera",
  },
] as const satisfies readonly Preset[];

// --- Structure control (ControlNet-style conditioning) ---

export const CONTROL_TYPES = [
  {
    id: "canny",
    label: "Canny 엣지",
    prompt: "a Canny edge map (white edges on a black background)",
  },
  {
    id: "lineart",
    label: "라인아트",
    prompt: "a clean line drawing (dark lines on a white background)",
  },
  {
    id: "depth",
    label: "뎁스",
    prompt: "a grayscale depth map (near surfaces bright, far surfaces dark)",
  },
  {
    id: "sketch",
    label: "스케치·매스",
    prompt: "a hand-drawn sketch or massing model of the building",
  },
] as const satisfies readonly Preset[];
export type ControlType = (typeof CONTROL_TYPES)[number]["id"];

export const ADHERENCE = [
  {
    id: "strict",
    label: "엄격",
    prompt:
      "Follow the guide's geometry exactly: identical outlines, openings, proportions, perspective and camera.",
  },
  {
    id: "balanced",
    label: "균형",
    prompt:
      "Follow the guide's overall massing, perspective and composition; small details may be refined.",
  },
  {
    id: "loose",
    label: "자유",
    prompt: "Use the guide loosely for composition only; the design may evolve creatively.",
  },
] as const satisfies readonly Preset[];

// --- Inpaint quick instructions ---

export const INPAINT_QUICK = [
  // These fill the (user-editable) instruction box, so they're in Korean;
  // the edit prompt tells the model the instruction may be Korean.
  {
    id: "remove",
    label: "제거",
    prompt: "칠한 부분의 물체를 지우고 주변 배경으로 자연스럽게 채워줘.",
  },
  {
    id: "window",
    label: "창호 변경",
    prompt: "칠한 부분을 바닥부터 천장까지 이어지는 큰 통창으로 바꿔줘.",
  },
  { id: "tree", label: "나무 추가", prompt: "칠한 부분에 잎이 무성한 큰 활엽수를 추가해줘." },
  {
    id: "sky",
    label: "하늘 교체",
    prompt: "칠한 부분을 옅은 구름이 있는 맑고 극적인 하늘로 바꿔줘.",
  },
  {
    id: "material",
    label: "재질 변경",
    prompt: "칠한 부분의 재질을 따뜻한 톤의 세로 목재 루버로 바꿔줘.",
  },
] as const satisfies readonly Preset[];

export const PRESET_IDS = {
  buildingType: ids(BUILDING_TYPES),
  view: ids(VIEWS),
  style: ids(STYLES),
  lighting: ids(LIGHTINGS),
  control: ids(CONTROL_TYPES),
  adherence: ids(ADHERENCE),
  cameraProjection: typedIds(CAMERA_PROJECTIONS),
  cameraHeight: typedIds(CAMERA_HEIGHTS),
  cameraAzimuth: typedIds(CAMERA_AZIMUTHS),
  cameraLens: typedIds(CAMERA_LENSES),
  cameraDistance: typedIds(CAMERA_DISTANCES),
  cameraComposition: typedIds(CAMERA_COMPOSITIONS),
  cameraVerticals: typedIds(CAMERA_VERTICALS),
};
