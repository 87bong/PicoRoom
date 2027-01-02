using System.Reflection;
using System.Runtime.InteropServices;

[assembly: AssemblyTitle(PicoRoom.AppInfo.Name)]
[assembly: AssemblyProduct(PicoRoom.AppInfo.Name)]
[assembly: AssemblyDescription("초경량 무설치 포터블 사진 보정 스튜디오 (Lightroom급 보정 · 마이필터 · AI 영역 선택 · 일괄 내보내기)")]
[assembly: AssemblyCopyright("Copyright © 2027 " + PicoRoom.AppInfo.Author)]
[assembly: AssemblyVersion(PicoRoom.AppInfo.Version + ".0")]
[assembly: AssemblyFileVersion(PicoRoom.AppInfo.Version + ".0")]
[assembly: AssemblyInformationalVersion(PicoRoom.AppInfo.Version)]
[assembly: ComVisible(false)]

namespace PicoRoom
{
    /// <summary>
    /// ★ 배포 전에 여기만 바꾸면 됩니다 ★
    /// </summary>
    internal static class AppInfo
    {
        /// <summary>프로그램 이름 (창 제목, 저장 폴더 이름 등에 사용)</summary>
        public const string Name = "PicoRoom";

        /// <summary>현재 버전. 새 버전을 낼 때마다 올려주세요. (예: 1.0.0 → 1.0.1)</summary>
        public const string Version = "1.0.1";

        /// <summary>만든 사람 (정보 화면 / 하단 푸터에 표시)</summary>
        public const string Author = "bONg";

        /// <summary>내 블로그 주소 (정보 화면, 업데이트 기본 링크 등에 사용)</summary>
        public const string BlogUrl = "https://blog.naver.com/10hsb04";
        public const string BlogDisplay = "blog.naver.com/10hsb04";

        /// <summary>PicoRoom 공식 블로그 소개글 주소 (발행 후 글 번호까지 넣으세요)</summary>
        public const string PostUrl = "https://blog.naver.com/10hsb04/224539323425";

        /// <summary>GitHub 저장소 주소</summary>
        public const string GitHubUrl = "https://github.com/87bong/PicoRoom";

        /// <summary>
        /// 최신 버전 정보(version.json) Raw 주소.
        /// </summary>
        public const string UpdateJsonUrl = "https://raw.githubusercontent.com/87bong/PicoRoom/main/version.json";

        public static bool UpdateConfigured
        {
            get { return !UpdateJsonUrl.Contains("YOUR_GITHUB_ID"); }
        }
    }
}
