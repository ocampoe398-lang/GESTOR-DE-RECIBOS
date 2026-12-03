Option Explicit

Dim fso, shell, appDir, nodeExe, url, ready, i, browserExe
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

appDir = fso.GetParentFolderName(WScript.ScriptFullName)
url = "http://127.0.0.1:3456"

Function FindFirstFile(paths)
  Dim p
  For Each p In paths
    If p <> "" And fso.FileExists(p) Then
      FindFirstFile = p
      Exit Function
    End If
  Next
  FindFirstFile = ""
End Function

Function IsServerReady(checkUrl)
  On Error Resume Next
  Dim http
  Set http = CreateObject("MSXML2.XMLHTTP")
  http.Open "GET", checkUrl, False
  http.Send
  If Err.Number = 0 And http.Status = 200 Then
    IsServerReady = True
  Else
    IsServerReady = False
  End If
  On Error GoTo 0
End Function

If Not IsServerReady(url & "/api/config") Then
  nodeExe = FindFirstFile(Array( _
    "C:\Program Files\nodejs\node.exe", _
    "C:\Program Files (x86)\nodejs\node.exe" _
  ))

  If nodeExe = "" Then
    MsgBox "No se encontro Node.js instalado. Ejecuta primero Instalar_en_PC_nueva.bat.", 48, "Gestor de Recibos"
    WScript.Quit 1
  End If

  shell.CurrentDirectory = appDir
  ' 0 = ventana completamente oculta (sin CMD ni PowerShell)
  shell.Run """" & nodeExe & """ """ & appDir & "\server.js""", 0, False

  ready = False
  For i = 1 To 40
    WScript.Sleep 250
    If IsServerReady(url & "/api/config") Then
      ready = True
      Exit For
    End If
  Next
End If

' Abrir en modo ventana de aplicacion nativa (sin barra de direcciones ni pesta??as)
Dim localAppData
localAppData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")

browserExe = FindFirstFile(Array( _
  "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", _
  "C:\Program Files\Microsoft\Edge\Application\msedge.exe", _
  "C:\Program Files\Google\Chrome\Application\chrome.exe", _
  "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe", _
  localAppData & "\Google\Chrome\Application\chrome.exe" _
))

If browserExe <> "" Then
  shell.Run """" & browserExe & """ --app=" & url & " --window-size=1360,860", 1, False
Else
  shell.Run url, 1, False
End If
