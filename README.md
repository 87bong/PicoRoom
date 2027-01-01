# PicoRoom

블로그 · 쇼핑몰 · 영수증 리뷰 작성을 위한 **초경량 무설치 포터블 사진 보정 스튜디오**입니다.  
Windows 10/11 기본 내장 `.NET Framework 4.8` + `WebView2` + `WebGL2` GPU 셰이더로 동작하며, ZIP 압축을 풀고 `PicoRoom.exe`만 실행하면 바로 사용할 수 있습니다.

- **만든이 블로그:** [bONg 블로그](https://blog.naver.com/10hsb04)
- **공식 소개글:** [네이버 블로그 소개글](https://blog.naver.com/10hsb04/224539323425)
- **다운로드:** [GitHub Releases v1.0.0](https://github.com/87bong/PicoRoom/releases/tag/v1.0.0)
- **GitHub 저장소:** [87bong/PicoRoom](https://github.com/87bong/PicoRoom)

---

## 주요 기능

- **갤럭시 마이필터 & 원클릭 자동 보정**
  - **마이필터:** 마음에 드는 레퍼런스 사진의 색감·명암 분포(CIE Lab 3D LUT)를 추출해 저장하고, 강도(0~100%)를 조절하며 여러 사진에 동일하게 적용
  - **원클릭 자동 보정:** 칙칙한 RAW 사진이나 어두운 사진의 노출·대비·화이트밸런스를 클릭 한 번으로 자동 보정
  - **리뷰 원클릭 세트:** `네이버 블로그(1080px)`, `쇼핑몰/영수증(1:1 · 500KB)`, `투명 PNG 스티커(AI 누끼+외곽선)`
  - 기본 리뷰 프리셋 8종 + 사용자 프리셋 저장 + `.cube` 3D LUT 파일 지원
- **라이트룸급 60fps WebGL2 비파괴 보정**
  - 실시간 RGB/휘도 히스토그램, 전/후 분할 비교(`\` 키)
  - 기본 10종(색온도·색조·노출·대비·하이라이트·섀도우·흰색·검정·생동감·채도)
  - **톤 커브** (RGB / R / G / B 채널별 인터랙티브 스플라인)
  - **8색 HSL 색상 믹서**, **3-Way 컬러 그레이딩 휠**
  - 명료도 · 디헤이즈 · 샤프닝 · 노이즈 감소 · 비네팅 · 필름 그레인
- **크롭 & 회전**
  - 자유 / 원본 / 1:1 / 4:3 / 3:4 / 16:9 / 9:16 비율, 수평 미세 회전(-45°~+45°), 90° 회전, 좌우/상하 반전
- **포토샵식 2단계 영역 선택 & 마스크 레이어**
  - **1단계 · 영역 선택:** 초경량 오프라인 **`u2netp.onnx` (4.4MB, Apache 2.0)** AI 피사체 선택, `＋ 영역 추가 / － 영역 빼기` 전용 스위치(`우클릭`·`Alt` 빼기), **빠른선택(드래그 경계 스냅) · 다각형 · 자석 · 브러시 · 사각형 · 원형**, 영역 반전, 페더링, 여백(팽창/침식)
  - **2단계 · 잡은 영역에 효과 적용:** **모자이크 · 블러/배경 아웃포커싱 · 투명 PNG 배경제거 + 외곽선(실선/점선/색상/두께) · 부분 색보정**
  - **빠른 1클릭 가리기:** 배경 아웃포커싱, 사각/브러시 모자이크·블러 즉시 적용
- **리뷰 실전 워크플로우 & 포맷 지원**
  - 입력 포맷: `JPG`, `PNG`, `WEBP`, `HEIC/HEIF`, **`RAW` (`CR2/CR3/NEF/ARW/DNG/RAF/ORF/RW2` 등, `LibRaw` 내장)**
  - 워터마크: 텍스트 / PNG 로고 (9방향 위치, 여백, 회전, 투명도, 전체 반복 타일)
  - **리사이즈 & 최대 용량(KB) 자동 맞춤**, EXIF/GPS 개인정보 자동 제거
  - 보정 설정 복사/붙여넣기/일괄 동기화, **클립보드 바로 복사(`Ctrl+C`)**, 선별(♥)/선택/전체 **일괄 내보내기**
  - 자동 업데이트 확인 (`version.json` 기반)

---

## 기본 단축키

| 기능 | 단축키 | 기능 | 단축키 |
|---|---|---|---|
| 사진 열기 | `Ctrl+O` | 일괄 내보내기 | `Ctrl+E` |
| 이전 / 다시 | `Ctrl+Z` / `Ctrl+Y` | 이미지 클립보드 복사 | `Ctrl+C` |
| 보정 설정 복사 | `Ctrl+Shift+C` | 보정 설정 붙여넣기 | `Ctrl+Shift+V` |
| 원본 / 보정후 전환 | `\` | 원본·보정후 나란히 보기 | `Y` |
| A컷(♥) 선별 토글 | `P` | 사진 목록에서 제거 | `Delete` |
| 크롭 탭 | `C` | 영역/마스크 탭 | `M` |
| 맞춤 보기 / 100% | `0` / `1` | 브러시 크기 조절 | `[` / `]` |
| 이전 / 다음 사진 | `←` / `→` | 화면 이동(패닝) | `Space + 드래그` |

---

## 포터블 폴더 구성

```text
PicoRoom/
  ├── PicoRoom.exe                         # 메인 실행 파일 (x64)
  ├── Microsoft.Web.WebView2.Core.dll      # WebView2 호스트
  ├── Microsoft.Web.WebView2.WinForms.dll
  ├── WebView2Loader.dll
  ├── raw_r.dll (+ jpeg8/lcms2/zlib1.dll)  # 카메라 RAW 디코더 (LibRaw)
  ├── www/                                 # WebGL2 GPU 스튜디오 UI + ONNX Runtime Web
  ├── models/
  │     └── u2netp.onnx                    # 초경량 AI 자동 누끼 모델 (4.4MB, Apache 2.0)
  ├── presets/                             # 포터블 마이필터·프리셋 저장 폴더
  ├── licenses/                            # 오픈소스 라이선스 전문 및 고지서
  └── LICENSE                              # PicoRoom MIT 라이선스
```

- **실행 환경:** Windows 10 / 11 (`.NET Framework 4.8` 및 `Edge WebView2` 기본 탑재)
- **설정 저장:** `exe` 옆 `settings.json` 및 `presets/` (쓰기 권한이 없는 폴더일 때만 `%AppData%\PicoRoom` 자동 폴백)
- **SmartScreen 안내:** 코드 서명이 없는 개인 제작 프로그램이므로 처음 실행 시 *"Windows의 PC 보호"* 창이 뜰 수 있습니다. **추가 정보 → 실행**을 누르면 정상 실행됩니다.

---

## 오픈소스 라이선스 안내

포함된 모든 AI 모델과 라이브러리는 **상업적 이용 및 재배포가 가능한 오픈소스**입니다.
- **U²-Net (`u2netp.onnx`)** — Apache License 2.0
- **ONNX Runtime Web (`1.18.0`)** — MIT License
- **Microsoft Edge WebView2 SDK** — Microsoft WebView2 SDK License
- **LibRaw (`raw_r.dll` 동적 링크)** — LGPL 2.1 / CDDL 1.0

자세한 라이선스 원문은 배포 폴더의 `licenses/` 폴더에서 확인할 수 있습니다.

---

## 직접 빌드하기

Visual Studio Build Tools(Roslyn `csc.exe`)가 설치된 환경에서 아래 명령을 실행하면 의존성 다운로드 → 아이콘 생성 → 컴파일 → 포터블 ZIP 생성까지 자동으로 진행됩니다.

```powershell
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

빌드 결과물: `dist\PicoRoom\` 포터블 폴더 및 `dist\PicoRoom_v1.0.0.zip`
