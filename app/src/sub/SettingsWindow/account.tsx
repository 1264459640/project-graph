import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  accountServiceBaseUrl,
  createAuthClientFor,
  isValidHttpUrl,
  normalizeBaseUrl,
} from "@/core/service/AuthClient";
import { UserState, type ServerConfig } from "@/core/service/UserState";
import type { AuthUser } from "@/state";
import { currentUserAtom, store } from "@/state";
import { getAppVersion, getDeviceId } from "@/utils/otherApi";
import { fetch } from "@tauri-apps/plugin-http";
import { useAtom } from "jotai";
import { Globe, LoaderCircle, LogIn, LogOut, Mail, PlugZap } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

async function appHeaders() {
  return {
    "x-app-name": "Project Graph",
    "x-app-version": await getAppVersion(),
    "x-device-id": await getDeviceId(),
  };
}

export default function AccountTab() {
  const [user] = useAtom(currentUserAtom);
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);

  useEffect(() => {
    let cancelled = false;
    UserState.getServerConfig().then((config) => {
      if (!cancelled) setServerConfig(config);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!serverConfig) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
        <LoaderCircle className="mr-2 size-4 animate-spin" />
        正在读取账户配置...
      </div>
    );
  }

  if (user) {
    return (
      <UserInfo
        user={user}
        serverConfig={serverConfig}
        onSignOut={async () => {
          try {
            const session = await UserState.getSession();
            const baseUrl = session?.serverApiBaseUrl || serverConfig.apiBaseUrl;
            const client = createAuthClientFor(baseUrl);
            if (client) {
              await client.signOut();
            }
          } catch (error) {
            toast.error(
              `服务器退出登录失败：${error instanceof Error ? error.message : String(error)}，已清除本地登录`,
            );
          } finally {
            await UserState.clearSession();
            store.set(currentUserAtom, null);
            toast.success("已退出登录");
          }
        }}
      />
    );
  }

  return (
    <LoginForm
      serverConfig={serverConfig}
      onServerConfigChange={async (config) => {
        await UserState.setServerConfig(config);
        setServerConfig(config);
      }}
      onLogin={(u) => store.set(currentUserAtom, u as AuthUser)}
    />
  );
}

function ServerSettings({
  config,
  editable,
  onChange,
}: {
  config: ServerConfig;
  editable: boolean;
  onChange: (config: ServerConfig) => void;
}) {
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState("");
  const isOfficial = normalizeBaseUrl(config.apiBaseUrl) === normalizeBaseUrl(accountServiceBaseUrl);

  const testConnection = async (target: ServerConfig) => {
    if (!isValidHttpUrl(target.apiBaseUrl)) {
      setStatus("服务地址无效，请输入 http(s):// 开头的地址");
      return;
    }
    setTesting(true);
    setStatus("");
    try {
      const response = await fetch(`${normalizeBaseUrl(target.apiBaseUrl)}/api/public/info`);
      if (!response.ok) {
        setStatus(`连接失败：HTTP ${response.status}`);
        return;
      }
      const info = (await response.json()) as { name?: string; serverName?: string; registrationOpen?: boolean };
      setStatus(
        `连接成功：${info.serverName || info.name || "协作服务器"}（${info.registrationOpen === false ? "暂未开放注册" : "开放注册"}）`,
      );
    } catch (error) {
      setStatus(`连接失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="w-full space-y-2 rounded-md border p-3">
      <div className="flex items-center gap-2 text-sm font-medium">
        <Globe className="size-4" />
        账户服务器
      </div>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant={isOfficial ? "default" : "outline"}
          disabled={!editable}
          onClick={() => onChange({ apiBaseUrl: accountServiceBaseUrl, collabBaseUrl: "" })}
        >
          官方 Graphif
        </Button>
        <Button
          size="sm"
          variant={!isOfficial ? "default" : "outline"}
          disabled={!editable}
          onClick={() => onChange({ apiBaseUrl: "", collabBaseUrl: "" })}
        >
          自建服务器
        </Button>
      </div>
      <div className="space-y-1">
        <label className="text-muted-foreground text-xs">账户服务地址（API）</label>
        <Input
          value={config.apiBaseUrl}
          disabled={!editable || isOfficial}
          placeholder="http://192.168.1.10:3000"
          onChange={(e) => onChange({ ...config, apiBaseUrl: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <label className="text-muted-foreground text-xs">协作服务地址（可选，留空自动推导）</label>
        <Input
          value={config.collabBaseUrl}
          disabled={!editable || isOfficial}
          placeholder="http://192.168.1.10:3100"
          onChange={(e) => onChange({ ...config, collabBaseUrl: e.target.value })}
        />
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={testing || !editable} onClick={() => void testConnection(config)}>
          {testing ? <LoaderCircle className="animate-spin" /> : <PlugZap />}
          测试连接
        </Button>
        {status && <span className="text-muted-foreground truncate text-xs">{status}</span>}
      </div>
    </section>
  );
}

function LoginForm({
  serverConfig,
  onServerConfigChange,
  onLogin,
}: {
  serverConfig: ServerConfig;
  onServerConfigChange: (config: ServerConfig) => Promise<void>;
  onLogin: (user: AuthUser) => void;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const normalizedApiBase = normalizeBaseUrl(serverConfig.apiBaseUrl);

  const persistServer = async () => {
    if (!isValidHttpUrl(normalizedApiBase)) {
      setError("请输入有效的服务器地址（http:// 或 https:// 开头）");
      return false;
    }
    await onServerConfigChange({ ...serverConfig, apiBaseUrl: normalizedApiBase });
    return true;
  };

  const submit = async (action: "login" | "register") => {
    if (loading) return;
    if (!email.trim()) {
      setError("请输入邮箱");
      return;
    }
    if (!password) {
      setError("请输入密码");
      return;
    }
    if (action === "register" && !name.trim()) {
      setError("请输入昵称");
      return;
    }
    setLoading(true);
    setError("");
    try {
      if (!(await persistServer())) return;
      const client = createAuthClientFor(normalizedApiBase);
      if (!client) {
        setError("账户服务地址无效");
        return;
      }
      const headers = await appHeaders();
      if (action === "register") {
        const { error: signUpError } = await client.signUp.email(
          { name: name.trim(), email: email.trim(), password },
          { headers },
        );
        if (signUpError) {
          setError(signUpError.message ?? "注册失败，请检查填写内容");
          return;
        }
      }
      const { data, error: authError } = await client.signIn.email({ email: email.trim(), password }, { headers });
      if (authError) {
        setError(
          authError.message ??
            (action === "register" ? "注册成功但自动登录失败，请手动登录" : "登录失败，请检查邮箱和密码"),
        );
        return;
      }
      if (!data?.user || !data.token) {
        setError("登录未完成，账户服务没有返回有效会话，请重试");
        return;
      }
      await UserState.setSession({
        user: data.user as AuthUser,
        token: data.token,
        serverApiBaseUrl: normalizedApiBase,
      });
      onLogin(data.user as AuthUser);
      toast.success(action === "register" ? "注册成功" : "登录成功");
    } catch (e) {
      setError(e instanceof Error ? e.message : "网络错误，请稍后重试");
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") void submit(mode);
  };

  return (
    <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center gap-4 overflow-auto py-4">
      <ServerSettings
        config={serverConfig}
        editable={!loading}
        onChange={(config) => void onServerConfigChange(config)}
      />

      <div className="space-y-1 text-center">
        <LogIn className="mx-auto size-8 opacity-50" />
        <h2 className="text-lg font-medium">{mode === "login" ? "登录" : "注册"}</h2>
        <p className="text-muted-foreground text-xs">
          {isOfficialServer(normalizedApiBase)
            ? "使用 Graphif 官方账户"
            : `账户服务器：${normalizedApiBase || "未填写"}`}
        </p>
      </div>

      <div className="flex w-full gap-2">
        <Button
          size="sm"
          className="flex-1"
          variant={mode === "login" ? "default" : "outline"}
          onClick={() => setMode("login")}
        >
          登录
        </Button>
        <Button
          size="sm"
          className="flex-1"
          variant={mode === "register" ? "default" : "outline"}
          onClick={() => setMode("register")}
        >
          注册
        </Button>
      </div>

      <div className="w-full space-y-3">
        {mode === "register" && (
          <div className="space-y-1">
            <label className="text-muted-foreground text-xs">昵称</label>
            <Input
              placeholder="你的昵称"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={handleKeyDown}
            />
          </div>
        )}
        <div className="space-y-1">
          <label className="text-muted-foreground text-xs">邮箱</label>
          <Input
            placeholder="your@email.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={handleKeyDown}
            autoFocus
          />
        </div>
        <div className="space-y-1">
          <label className="text-muted-foreground text-xs">密码</label>
          <Input
            type="password"
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>
      </div>

      {error && <p className="text-destructive text-sm">{error}</p>}

      <Button className="w-full" onClick={() => void submit(mode)} disabled={loading}>
        {loading ? <LoaderCircle className="animate-spin" /> : <LogIn />}
        {loading ? "处理中..." : mode === "login" ? "登录" : "注册并登录"}
      </Button>
    </div>
  );
}

function isOfficialServer(apiBaseUrl: string): boolean {
  return normalizeBaseUrl(apiBaseUrl) === normalizeBaseUrl(accountServiceBaseUrl);
}

function UserInfo({
  user,
  serverConfig,
  onSignOut,
}: {
  user: AuthUser;
  serverConfig: ServerConfig;
  onSignOut: () => Promise<void>;
}) {
  const avatarChar = (user.name || user.email || "").charAt(0).toUpperCase();
  const [signingOut, setSigningOut] = useState(false);

  return (
    <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center gap-6">
      <div className="bg-primary/15 flex size-16 items-center justify-center rounded-full text-2xl font-medium">
        {avatarChar}
      </div>

      <div className="space-y-2 text-center">
        {user.name && <h2 className="text-lg font-medium">{user.name}</h2>}
        <div className="text-muted-foreground flex items-center justify-center gap-1.5 text-sm">
          <Mail className="size-3.5" />
          {user.email}
        </div>
        <div className="text-muted-foreground flex items-center justify-center gap-1.5 text-xs">
          <Globe className="size-3.5" />
          服务器：{isOfficialServer(serverConfig.apiBaseUrl) ? "官方 Graphif" : serverConfig.apiBaseUrl}
        </div>
        {user.emailVerified && (
          <span className="inline-block rounded-full bg-green-500/15 px-2.5 py-0.5 text-xs text-green-600">已验证</span>
        )}
      </div>

      <Button
        variant="outline"
        className="w-full"
        disabled={signingOut}
        onClick={async () => {
          setSigningOut(true);
          try {
            await onSignOut();
          } finally {
            setSigningOut(false);
          }
        }}
      >
        {signingOut ? <LoaderCircle className="mr-1.5 animate-spin" /> : <LogOut className="mr-1.5 size-4" />}
        退出登录
      </Button>
    </div>
  );
}
