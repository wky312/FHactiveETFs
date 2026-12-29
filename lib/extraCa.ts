/* 補中繼憑證（給 Node 端 fetch 用）。
   ──────────────────────────────────────────────────────────────────
   2026-12-29：復華官網（www.fhtrust.com.tw）換成 GlobalSign 新憑證，但伺服器只送自己的憑證、
   沒送中間那張「GlobalSign GCC R46 OV TLS CA 2025」。瀏覽器會自己去抓補上所以看起來正常，
   Node（undici fetch）不會 → UNABLE_TO_VERIFY_LEAF_SIGNATURE，持股／淨值／申贖全抓不到。
   這裡把那張中繼憑證加進 Node 的預設信任清單（不是關掉驗證：它本身由 GlobalSign Root R46 簽發，
   仍要串到系統信任的根憑證才會過）。復華日後若修好、改送完整鏈，這段留著也無害。
   來源：https://secure.globalsign.com/cacert/gsgccr46ovtlsca2025.crt（有效至 2029-06-23）
   SHA-256：D1:60:E2:DE:4E:56:CB:10:B6:6C:1C:B0:AD:CB:79:CF:93:C7:8D:CD:9D:B3:0C:20:18:22:02:62:C0:40:63:F9
   Python 端（scripts/）用同一張：scripts/certs/globalsign_gcc_r46_ov_tls_ca_2025.pem。
   用法：在會打復華的模組最上面 `import './extraCa';`（side-effect import，只會執行一次）。 */
import tls from 'node:tls';

const GLOBALSIGN_GCC_R46_OV_TLS_CA_2025 = `-----BEGIN CERTIFICATE-----
MIIFfDCCA2SgAwIBAgIRAIRDWJCDb2c5QYLLnJpdyZ8wDQYJKoZIhvcNAQELBQAw
RjELMAkGA1UEBhMCQkUxGTAXBgNVBAoTEEdsb2JhbFNpZ24gbnYtc2ExHDAaBgNV
BAMTE0dsb2JhbFNpZ24gUm9vdCBSNDYwHhcNMjUwOTE3MDI1NTU2WhcNMjkwNjIz
MDAwMDAwWjBUMQswCQYDVQQGEwJCRTEZMBcGA1UEChMQR2xvYmFsU2lnbiBudi1z
YTEqMCgGA1UEAxMhR2xvYmFsU2lnbiBHQ0MgUjQ2IE9WIFRMUyBDQSAyMDI1MIIB
IjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA1JyrGiv+210Lw4LTp9qxx9WC
o6w8HnxcTKr5XwR6WwtKidGXriLqGXtBINGTi4HUZ1Vl3FUIvscLwNcq2DRLwjWs
cYFNClVnuSw4CtwAcfa7Iltz+0FmFeh/KOWv5BfgCxAo9FaeXRG725b2eedo/7fb
0zBc6M/XcfQREVteZ6GovnLE96+T8RzRImvX38Y8vZoulp/XWv3p09C1pgp/53+1
itDl7xbrM4sglGNkeJ5LBN2dOR1sqWCMZ/V4a4cPQwopBtZis1vVh7/k4S6Ysgk0
CTi5vei0RSEIhxoFk48BHSXzTA4FJxqjfauYCZ4M5tmZ/R5VgXOZ4Ck/PifnXQID
AQABo4IBVTCCAVEwDgYDVR0PAQH/BAQDAgGGMBMGA1UdJQQMMAoGCCsGAQUFBwMB
MBIGA1UdEwEB/wQIMAYBAf8CAQAwHQYDVR0OBBYEFGl0Pq/DWwGVSe4UQVqT+rEw
mNqiMB8GA1UdIwQYMBaAFANcq3OBh6jMsKbVlOI2lkn/BZksMHsGCCsGAQUFBwEB
BG8wbTAuBggrBgEFBQcwAYYiaHR0cDovL29jc3AuZ2xvYmFsc2lnbi5jb20vcm9v
dHI0NjA7BggrBgEFBQcwAoYvaHR0cDovL3NlY3VyZS5nbG9iYWxzaWduLmNvbS9j
YWNlcnQvcm9vdHI0Ni5jcnQwNgYDVR0fBC8wLTAroCmgJ4YlaHR0cDovL2NybC5n
bG9iYWxzaWduLmNvbS9yb290cjQ2LmNybDAhBgNVHSAEGjAYMAgGBmeBDAECAjAM
BgorBgEEAaAyCgECMA0GCSqGSIb3DQEBCwUAA4ICAQBEUTiKxe5jEintARUvLBm9
qWZtGiOSV9E+3bntbFFBDBAroqwB6Cj53Zp/W08HwgxaPXdkVaRNYHB/eAatEtSm
1ldtoorfPc+mVlzbwCwfbpIs2uqW5rF78ne37qy2o+iVnJptq9AzPnlC03+zhhB9
JwmjUXVtPuqQZ96tFl0fAT77xGSLzCO8yfEDrxCqdWz2wneShSbCCsC15JB07OgO
StE+MsVBkwe5+PNzAlAr8NZ6f8mzeY/FzaBzlhYw5+c1yyzXJqp+gjRXWrLpD3Ho
hGOvIXIvCBnyVrYI/HPe6DR5w7oteui9Rt0xfUUudaTkt0iz7fc23eGboZ+bpvgT
gbd/kYK6JOrxawMyfBYxrR5zDHIJX0Mws99DNgACKBUfFadKAfwFw0+0airY5WAI
Xs8yhCb5XGwyzVpcB30BrQbWtqdI0PoE9usNvNbH3YFGfuS8oRmAJEgUUQnwOoGK
jMWtHacw0n8QESdRM274LJvLd9nwawYU4svJpf06FtKPqGH3nXefL741NO9KzDAG
PM11YScyJVfYdBDXFM86HU1fBGTKlkLcG/qMJxOqppY4wydRI3koSH6A78nO2QaJ
yqjTOQyCNHaSlmGjdiOvhJ8y1PiazHnuvWBx6z+7JJF2ukqqfjlSARwyfkfnRUIY
la7ZYEqcc56eoPAiElhvrg==
-----END CERTIFICATE-----
`;

let installed = false;
export function installExtraCa(): void {
  if (installed) return;
  installed = true;
  try {
    // Node ≥ 22.19 / 24.5 才有；舊版沒有就跳過（行為同修正前）。
    const t = tls as typeof tls & {
      setDefaultCACertificates?: (certs: string[]) => void;
      getCACertificates?: (type?: 'default' | 'system' | 'bundled' | 'extra') => string[];
    };
    if (typeof t.setDefaultCACertificates !== 'function' || typeof t.getCACertificates !== 'function') return;
    const cur = t.getCACertificates('default');
    if (cur.some(c => c.trim() === GLOBALSIGN_GCC_R46_OV_TLS_CA_2025.trim())) return;
    t.setDefaultCACertificates([...cur, GLOBALSIGN_GCC_R46_OV_TLS_CA_2025]);
  } catch {
    // 失敗就維持原狀，不影響其他來源
  }
}
installExtraCa();
