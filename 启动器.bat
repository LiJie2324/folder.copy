@echo off
REM ============================================================
REM  Folder Diff 启动器（便携版专用）
REM ============================================================
REM  解决问题：electron-builder portable 模式下 .exe 是 SFX 自解压
REM  格式，双击启动后 cwd 会变成 %TEMP%，导致 ignore-rules.txt 和
REM  profiles.json 被写到 Temp 而不是 .exe 所在目录。
REM
REM  本启动器绕过这个问题：把数据目录显式设为启动器所在目录，
REM  数据文件就跟程序走（c:\userdata\ 下启动就在这里创建）。
REM
REM  提示：再次双击本启动器，主进程单实例锁会聚焦现有窗口，
REM  不会再开新窗口（不会出现 dir1/dir2 被清空的情况）。
REM ============================================================

REM 切换到启动器所在目录
cd /d "%~dp0"

REM 数据目录 = 启动器所在目录（去掉路径尾部可能的 \）
set "DATA_DIR=%~dp0"
if "%DATA_DIR:~-1%"=="\" set "DATA_DIR=%DATA_DIR:~0,-1%"

REM 自动定位 .exe（任意版本的 "Folder Diff *.exe"）
set "EXE_PATH="
for %%f in ("Folder Diff*.exe") do (
    if not defined EXE_PATH set "EXE_PATH=%%f"
)

if not defined EXE_PATH (
    echo.
    echo  [启动器] 错误：在当前目录找不到 "Folder Diff*.exe"
    echo           请把此 .bat 放在 .exe 同目录后重试。
    echo.
    pause
    exit /b 1
)

echo  [启动器] 数据目录: %DATA_DIR%
echo  [启动器] 可执行文件: %EXE_PATH%
echo.

REM 启动 .exe，传递数据目录参数。
REM 如果已开一个窗口，主进程单实例锁会让新启动的进程退出，已有窗口被聚焦。
start "" "%EXE_PATH%" --userdata-dir="%DATA_DIR%"