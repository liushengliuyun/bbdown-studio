import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
  QrCode,
  RefreshCw,
  X,
} from "lucide-react";
import { api, type LoginStatus, type QrLoginInfo } from "../api";
import { errMsg } from "../types";

type Props = {
  onClose: () => void;
  onConfirmed: (login: LoginStatus) => void | Promise<void>;
};

type Phase = "loading" | "waiting" | "scanned" | "confirmed" | "expired" | "error";

export default function QrLoginModal({ onClose, onConfirmed }: Props) {
  const [qr, setQr] = useState<QrLoginInfo | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [message, setMessage] = useState("正在生成二维码…");

  const timerRef = useRef<number | undefined>(undefined);
  const confirmTimerRef = useRef<number | undefined>(undefined);
  const keyRef = useRef("");
  const closedRef = useRef(false);

  const clearTimer = () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  };

  const poll = useCallback(async () => {
    const key = keyRef.current;
    if (!key || closedRef.current) return;
    try {
      const r = await api.pollQrLogin(key);
      if (closedRef.current || key !== keyRef.current) return;
      if (r.state === "confirmed") {
        setPhase("confirmed");
        setMessage(r.message || "登录成功");
        if (r.login) await onConfirmed(r.login);
        confirmTimerRef.current = window.setTimeout(() => {
          if (!closedRef.current) onClose();
        }, 1000);
        return;
      }
      setPhase(r.state);
      setMessage(r.message);
      if (r.state === "waiting" || r.state === "scanned") {
        timerRef.current = window.setTimeout(
          () => void poll(),
          r.state === "scanned" ? 1200 : 1800,
        );
      }
    } catch (e) {
      if (closedRef.current) return;
      setPhase("error");
      setMessage(errMsg(e));
    }
  }, [onClose, onConfirmed]);

  const start = useCallback(async () => {
    clearTimer();
    setQr(null);
    setPhase("loading");
    setMessage("正在生成二维码…");
    keyRef.current = "";
    try {
      const info = await api.startQrLogin();
      if (closedRef.current) return;
      keyRef.current = info.key;
      setQr(info);
      setPhase("waiting");
      setMessage("请使用 B站手机客户端扫码登录");
      timerRef.current = window.setTimeout(() => void poll(), 1500);
    } catch (e) {
      if (closedRef.current) return;
      setPhase("error");
      setMessage(errMsg(e));
    }
  }, [poll]);

  useEffect(() => {
    closedRef.current = false;
    void start();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      closedRef.current = true;
      clearTimer();
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
      window.removeEventListener("keydown", onKey);
    };
    // Run only on mount; start/poll closures capture the initial props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label="扫码登录 Bilibili">
        <button className="icon-btn modal-close" onClick={onClose} title="关闭">
          <X size={18} />
        </button>
        <div className="modal-title">
          <QrCode size={18} /> 扫码登录 Bilibili
        </div>

        <div className="qr-frame">
          {qr ? (
            <img src={qr.image} alt="Bilibili 登录二维码" draggable={false} />
          ) : phase === "error" ? (
            <CircleAlert size={42} className="danger" />
          ) : (
            <LoaderCircle size={36} className="spin accent" />
          )}
        </div>

        <div className={`qr-status ${phase}`}>
          {(phase === "confirmed" || phase === "scanned") && <CheckCircle2 size={16} />}
          {phase === "error" && <CircleAlert size={16} />}
          {phase === "loading" && <LoaderCircle size={16} className="spin" />}
          <span>{message}</span>
        </div>

        {(phase === "expired" || phase === "error") && (
          <button className="btn primary" onClick={() => void start()}>
            <RefreshCw size={15} /> 刷新二维码
          </button>
        )}

        <div className="qr-tip">
          打开手机 B 站 → 右上角「+」→ 扫一扫；在手机上确认后会自动保存登录 Cookie，无需手动导入。
        </div>
      </div>
    </div>
  );
}
