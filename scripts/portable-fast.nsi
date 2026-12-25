; 提示词工坊 PromptCraft —— 快速启动的免安装（便携）版启动器（NSIS 3，仅 user 权限、静默）
; 原理：首次运行把内嵌程序释放到 %LOCALAPPDATA%\PromptCraft-Portable-Cache\<版本-包哈希>，
;       之后每次双击只检查标记文件并直接启动缓存目录的 PromptCraft.exe（秒开，不再解压）。
;       数据仍保存在本 exe 所在目录（PromptCraft-Data / PromptCraft-UserData）。
;       升级（包哈希变化）会自动释放到新缓存目录；同时清理旧版本缓存目录。
Unicode true
RequestExecutionLevel user
CRCCheck off
WindowIcon Off
AutoCloseWindow True
SetCompressor zlib

!ifndef APP_VERSION
  !define APP_VERSION "0.0.0"
!endif
!ifndef PAYLOAD_HASH
  !define PAYLOAD_HASH "dev"
!endif
!ifndef PAYLOAD_DIR
  !define PAYLOAD_DIR "payload"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "PromptCraft-Portable-Fast.exe"
!endif

Name "提示词工坊 PromptCraft 免安装版 ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\PromptCraft-Portable-Cache"

!define CACHE_ROOT "$LOCALAPPDATA\PromptCraft-Portable-Cache"
!define CACHE_DIR "$LOCALAPPDATA\PromptCraft-Portable-Cache\${APP_VERSION}-${PAYLOAD_HASH}"
!define MARKER "$LOCALAPPDATA\PromptCraft-Portable-Cache\${APP_VERSION}-${PAYLOAD_HASH}\.ready"

Function .onInit
  SetSilent silent
FunctionEnd

Section
  ; 1) 缓存是否已就绪？就绪则直接启动（两跳内到达 launch，不再读取内嵌 payload）
  IfFileExists "${MARKER}" launch 0
    ; 2) 首次（或升级后）：释放到缓存目录
    ; 仅清理其它版本的缓存目录（保留 ${CACHE_DIR} 以外无用的旧版本目录）
    FindFirst $0 $2 "${CACHE_ROOT}\*"
    clean_loop:
      StrCmp $2 "" clean_done
      StrCmp $2 "${APP_VERSION}-${PAYLOAD_HASH}" clean_next
      RMDir /r "${CACHE_ROOT}\$2"
      clean_next:
      FindNext $0 $2
      Goto clean_loop
    clean_done:
    FindClose $0
    CreateDirectory "${CACHE_DIR}"
    SetOutPath "${CACHE_DIR}"
    File /r "${PAYLOAD_DIR}\*.*"
    ; 写入就绪标记
    FileOpen $1 "${MARKER}" w
    FileWrite $1 "${APP_VERSION}-${PAYLOAD_HASH}"
    FileClose $1
  launch:
  ; 启动缓存中的程序；通过环境变量告知便携模式与数据目录（exe 所在目录）
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PC_PORTABLE_FAST", "1").r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_DATA_DIR", "$EXEDIR").r0'
  ExecWait '"${CACHE_DIR}\PromptCraft.exe" $0' $0
  SetErrorLevel $0
SectionEnd
