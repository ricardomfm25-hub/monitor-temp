"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "../../utils/supabase/client";
import { FirmwareVersionBadge } from "../components/FirmwareVersionBadge";
import { APP_VERSION_LABEL } from "../version";
import EnvironmentBadge from "../components/EnvironmentBadge";
import { isHiddenFromOperationalView } from "../environment";

function toInputValue(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return "";
  }
  return String(value);
}

function parseNumber(value) {
  if (value === "" || value === null || value === undefined) return null;
  const normalized = String(value).replace(",", ".");
  const numeric = Number(normalized);
  return Number.isNaN(numeric) ? null : numeric;
}

function formatDateTime(value) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "-";

  return d.toLocaleString("pt-PT", {
    timeZone: "Europe/Lisbon",
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatValue(value, suffix = "", digits = 1) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return "-";
  }
  return `${Number(value).toFixed(digits)}${suffix}`;
}

function SmallStat({ label, value }) {
  return (
    <div style={styles.smallStat}>
      <div style={styles.smallStatLabel}>{label}</div>
      <div style={styles.smallStatValue}>{value}</div>
    </div>
  );
}

function isMaintenanceActive(config) {
  const ts = config?.maintenance?.active_until
    ? new Date(config.maintenance.active_until).getTime()
    : NaN;
  return Number.isFinite(ts) && ts > Date.now();
}

function formatMaintenanceRemaining(config) {
  if (!isMaintenanceActive(config)) return "Inativo";
  const remainingMs = new Date(config.maintenance.active_until).getTime() - Date.now();
  const minutes = Math.max(1, Math.ceil(remainingMs / 60000));
  return `${minutes} min restantes`;
}

function getHardwareDiagnostics(device) {
  return device?.config?.hardware_diagnostics || device?.hardware_diagnostics || null;
}

function getHardwareComponentRows(device) {
  const diagnostics = getHardwareDiagnostics(device);
  const components = diagnostics?.components || {};
  return Object.entries(components).map(([key, value]) => ({
    key,
    label: value?.label || key,
    healthState:
      value?.health_state ||
      (value?.ok === true ? "HEALTHY" : value?.ok === false ? "FAULT" : "UNKNOWN"),
    confidence: value?.diagnostic_confidence || "UNKNOWN",
    detail: Object.entries(value || {})
      .filter(
        ([itemKey]) =>
          !["label", "ok", "health_state", "diagnostic_confidence"].includes(itemKey)
      )
      .map(([itemKey, itemValue]) => `${itemKey}: ${itemValue}`)
      .join(" · "),
  }));
}

function getCommunicationDiagnostics(device) {
  return (
    device?.config?.communication_diagnostics ||
    device?.communication_diagnostics ||
    {}
  );
}

function getInternalEnvironment(device) {
  return device?.config?.internal_environment || {};
}

function getWifiQuality(rssi) {
  const value = Number(rssi);
  if (!Number.isFinite(value)) return { label: "Sem dados", color: "#94a3b8" };
  if (value >= -55) return { label: "Excelente", color: "#22c55e" };
  if (value >= -67) return { label: "Boa", color: "#84cc16" };
  if (value >= -75) return { label: "Razoável", color: "#f59e0b" };
  return { label: "Fraca", color: "#ef4444" };
}

function formatCounter(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric.toLocaleString("pt-PT") : "-";
}

function FieldHelp({ children }) {
  return <div style={styles.fieldHelp}>{children}</div>;
}

function ConfigField({ label, help, children }) {
  return (
    <div style={styles.configField}>
      <div style={styles.configFieldLabel}>{label}</div>
      {children}
      <FieldHelp>{help}</FieldHelp>
    </div>
  );
}

function TogglePill({ checked, onClick, label, disabled = false }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={{
        ...styles.togglePill,
        ...(checked ? styles.togglePillActive : styles.togglePillInactive),
        ...(disabled ? styles.disabledButton : {}),
      }}
    >
      {label}
    </button>
  );
}

const HIDDEN_ADMIN_EMAILS = ["ricardomfm.25@gmail.com"];

function isHiddenSystemAdmin(user) {
  const email = String(user?.email || user?.user_email || user?.profile_email || "").toLowerCase();
  const role = String(user?.role || "").toLowerCase();
  const name = String(user?.full_name || user?.name || "").toLowerCase();

  return (
    HIDDEN_ADMIN_EMAILS.includes(email) ||
    (role === "super_admin" && name.includes("ricardo"))
  );
}

export default function AdminPage() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [users, setUsers] = useState([]);
  const [devices, setDevices] = useState([]);
  const [deviceAccess, setDeviceAccess] = useState([]);
  const [alertRecipients, setAlertRecipients] = useState([]);
  const [profile, setProfile] = useState(null);

  const [deviceSearch, setDeviceSearch] = useState("");
  const [clientSearch, setClientSearch] = useState("");
  const [selectedDevice, setSelectedDevice] = useState("");
  const [selectedClientId, setSelectedClientId] = useState("");
  const [selectedClientRole, setSelectedClientRole] = useState("viewer");

  const [newUser, setNewUser] = useState({
    full_name: "",
    email: "",
    password: "",
    role: "viewer",
  });

  const [accessUserId, setAccessUserId] = useState("");
  const [canEdit, setCanEdit] = useState(false);
  const [passwordDraft, setPasswordDraft] = useState("");
  const [showPasswordTools, setShowPasswordTools] = useState(false);

  const [deviceForm, setDeviceForm] = useState({
    device_id: "",
    name: "",
    location: "",
    temp_low_c: "",
    temp_high_c: "",
    hum_low: "",
    hum_high: "",
    hyst_c: "",
    hyst_hum: "",
    send_interval_s: "",
    offline_alert_after_min: "",
    display_standby_min: "",
    client_can_edit_technical: false,
  });

  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState("success");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [accessState, setAccessState] = useState("checking");

  const [creatingUser, setCreatingUser] = useState(false);
  const [savingAccess, setSavingAccess] = useState(false);
  const [savingDevice, setSavingDevice] = useState(false);
  const [savingAlertKey, setSavingAlertKey] = useState("");
  const [savingUserRole, setSavingUserRole] = useState(false);
  const [savingUserActive, setSavingUserActive] = useState(false);
  const [savingPasswordPermission, setSavingPasswordPermission] = useState(false);
  const [savingPasswordUpdate, setSavingPasswordUpdate] = useState(false);
  const [deletingUser, setDeletingUser] = useState(false);
  const [savingMaintenance, setSavingMaintenance] = useState(false);

  const nonAdminUsers = useMemo(
    () => users.filter((u) => u.role !== "super_admin"),
    [users]
  );

  const filteredDevices = useMemo(() => {
    const search = deviceSearch.trim().toLowerCase();
    if (!search) return devices;

    return devices.filter((device) => {
      const haystack = [
        device.device_id,
        device.name,
        device.location,
        device.status,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return haystack.includes(search);
    });
  }, [devices, deviceSearch]);

  const selectedDeviceData = useMemo(
    () => devices.find((d) => d.device_id === selectedDevice) || null,
    [devices, selectedDevice]
  );

  const selectedDeviceAccesses = useMemo(() => {
    if (!selectedDevice) return [];
    return deviceAccess.filter((row) => row.device_id === selectedDevice);
  }, [deviceAccess, selectedDevice]);

  const selectedDeviceClients = useMemo(() => {
    return selectedDeviceAccesses
      .map((access) => {
        const user = users.find((u) => u.id === access.user_id);
        if (!user || user.role === "super_admin") return null;
        return {
          ...user,
          access,
        };
      })
      .filter(Boolean);
  }, [selectedDeviceAccesses, users]);

  const filteredSelectedDeviceClients = useMemo(() => {
    const search = clientSearch.trim().toLowerCase();
    if (!search) return selectedDeviceClients;

    return selectedDeviceClients.filter((client) => {
      const haystack = [client.full_name, client.email, client.role]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(search);
    });
  }, [selectedDeviceClients, clientSearch]);

  const selectedClient = useMemo(
    () => users.find((u) => u.id === selectedClientId) || null,
    [users, selectedClientId]
  );

  const visibleUsers = (users || []).filter((user) => !isHiddenSystemAdmin(user));

  const loadData = useCallback(async ({ showLoader = false } = {}) => {
    if (showLoader) setLoading(true);
    else setRefreshing(true);

    setMessage("");
    setAccessState("checking");

    try {
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError) throw userError;
      if (!user) {
        setAccessState("signed_out");
        router.replace("/login");
        return;
      }

      const [
        { data: profileData, error: profileError },
        { data: profiles, error: profilesError },
        { data: devicesData, error: devicesError },
        { data: accessData, error: accessError },
        { data: alertData, error: alertError },
      ] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
        supabase.from("profiles").select("*").order("full_name"),
        supabase.from("devices").select("*").order("device_id"),
        supabase.from("device_access").select("*"),
        supabase
          .from("device_alert_recipients")
          .select("*")
          .order("device_id")
          .order("email"),
      ]);

      if (profileError) throw profileError;
      if (profilesError) throw profilesError;
      if (devicesError) throw devicesError;
      if (accessError) throw accessError;
      if (alertError) throw alertError;

      if (!profileData || profileData.role !== "super_admin") {
        setAccessState("denied");
        router.replace("/");
        return;
      }

      const safeUsers = profiles || [];
      const safeDevices = (devicesData || []).filter(
        (item) => !isHiddenFromOperationalView(item)
      );
      const safeAccesses = accessData || [];

      setProfile(profileData);
      setAccessState("allowed");
      setUsers(safeUsers);
      setDevices(safeDevices);
      setDeviceAccess(safeAccesses);
      setAlertRecipients(alertData || []);

      let nextSelectedDevice = selectedDevice;
      if (!nextSelectedDevice && safeDevices.length > 0) {
        nextSelectedDevice = safeDevices[0].device_id;
        setSelectedDevice(nextSelectedDevice);
      } else if (
        nextSelectedDevice &&
        !safeDevices.some((d) => d.device_id === nextSelectedDevice)
      ) {
        nextSelectedDevice = safeDevices[0]?.device_id || "";
        setSelectedDevice(nextSelectedDevice);
      }

      const deviceUsers = safeAccesses
        .filter((row) => row.device_id === nextSelectedDevice)
        .map((row) => row.user_id)
        .filter((userId) => {
          const user = safeUsers.find((u) => u.id === userId);
          return user && user.role !== "super_admin" && !isHiddenSystemAdmin(user);
        });

      if (!selectedClientId && deviceUsers.length > 0) {
        setSelectedClientId(deviceUsers[0]);
      } else if (
        selectedClientId &&
        !safeUsers.some((u) => u.id === selectedClientId)
      ) {
        setSelectedClientId(deviceUsers[0] || "");
      } else if (
        selectedClientId &&
        nextSelectedDevice &&
        !deviceUsers.includes(selectedClientId)
      ) {
        setSelectedClientId(deviceUsers[0] || "");
      }

      if (!accessUserId && safeUsers.some((u) => u.role !== "super_admin")) {
        const firstUser = safeUsers.find((u) => u.role !== "super_admin");
        setAccessUserId(firstUser?.id || "");
      } else if (
        accessUserId &&
        !safeUsers.some((u) => u.id === accessUserId)
      ) {
        const firstUser = safeUsers.find((u) => u.role !== "super_admin");
        setAccessUserId(firstUser?.id || "");
      }
    } catch (error) {
      setAccessState("error");
      setMessage(error?.message || "Erro ao carregar dados de administração.");
      setMessageType("error");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accessUserId, router, selectedClientId, selectedDevice, supabase]);

  useEffect(() => {
    loadData({ showLoader: true });
  }, [loadData]);

  useEffect(() => {
    if (!selectedDevice) return;
    const channel = supabase
      .channel(`sts-admin-device-${selectedDevice}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "devices",
          filter: `device_id=eq.${selectedDevice}`,
        },
        (payload) => {
          if (!payload?.new) return;
          setDevices((current) =>
            current.map((item) =>
              item.device_id === payload.new.device_id
                ? { ...item, ...payload.new }
                : item
            )
          );
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [selectedDevice, supabase]);

  useEffect(() => {
    if (!selectedDeviceData) {
      setDeviceForm({
        device_id: "",
        name: "",
        location: "",
        temp_low_c: "",
        temp_high_c: "",
        hum_low: "",
        hum_high: "",
        hyst_c: "",
        hyst_hum: "",
        send_interval_s: "",
        offline_alert_after_min: "",
        display_standby_min: "",
        client_can_edit_technical: false,
      });
      return;
    }

    const config = selectedDeviceData.config || {};

    setDeviceForm({
      device_id: selectedDeviceData.device_id || "",
      name: selectedDeviceData.name || "",
      location: selectedDeviceData.location || "",
      temp_low_c: toInputValue(config.temp_low_c),
      temp_high_c: toInputValue(config.temp_high_c),
      hum_low: toInputValue(config.hum_low),
      hum_high: toInputValue(config.hum_high),
      hyst_c: toInputValue(config.hyst_c),
      hyst_hum: toInputValue(config.hyst_hum),
      send_interval_s: toInputValue((parseNumber(config.send_interval_s) ?? 60) / 60),
      offline_alert_after_min: toInputValue(config.offline_alert_after_min ?? 6),
      display_standby_min: toInputValue(config.display_standby_min),
      client_can_edit_technical: Boolean(config.client_can_edit_technical),
    });
  }, [selectedDeviceData]);

  useEffect(() => {
    setPasswordDraft("");
    setShowPasswordTools(false);
    if (!selectedClient) {
      setSelectedClientRole("viewer");
      return;
    }
    setSelectedClientRole(selectedClient.role || "viewer");
  }, [selectedClient]);

  function getUserAlertRow(userId, deviceId) {
    return (
      alertRecipients.find(
        (row) => row.user_id === userId && row.device_id === deviceId
      ) || null
    );
  }

  async function createUser() {
    const full_name = newUser.full_name.trim();
    const email = newUser.email.trim().toLowerCase();
    const password = newUser.password;
    const role = newUser.role;

    if (!full_name || !email || !password) {
      setMessage("Preenche nome, email e password.");
      setMessageType("error");
      return;
    }

    setCreatingUser(true);
    setMessage("");

    try {
      const res = await fetch("/api/admin/create-user", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          full_name,
          email,
          password,
          role,
          can_change_password: false,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        setMessage(data?.error || "Erro ao criar utilizador.");
        setMessageType("error");
        return;
      }

      setMessage("Utilizador criado com sucesso.");
      setMessageType("success");

      setNewUser({
        full_name: "",
        email: "",
        password: "",
        role: "viewer",
      });

      await loadData();
    } catch (error) {
      setMessage(error?.message || "Erro inesperado ao criar utilizador.");
      setMessageType("error");
    } finally {
      setCreatingUser(false);
    }
  }

  async function updateSelectedClientRole() {
    if (!selectedClient) {
      setMessage("Seleciona um cliente deste dispositivo.");
      setMessageType("error");
      return;
    }

    if (!["viewer", "client_admin"].includes(selectedClientRole)) {
      setMessage("Role inválido.");
      setMessageType("error");
      return;
    }

    setSavingUserRole(true);
    setMessage("");

    try {
      const { error } = await supabase
        .from("profiles")
        .update({
          role: selectedClientRole,
        })
        .eq("id", selectedClient.id);

      if (error) throw error;

      setMessage("Role atualizada com sucesso.");
      setMessageType("success");
      await loadData();
    } catch (error) {
      setMessage(error?.message || "Erro ao atualizar role.");
      setMessageType("error");
    } finally {
      setSavingUserRole(false);
    }
  }

  async function toggleSelectedClientActive() {
    if (!selectedClient) {
      setMessage("Seleciona um cliente deste dispositivo.");
      setMessageType("error");
      return;
    }

    setSavingUserActive(true);
    setMessage("");

    try {
      const { error } = await supabase
        .from("profiles")
        .update({
          is_active: !selectedClient.is_active,
        })
        .eq("id", selectedClient.id);

      if (error) throw error;

      setMessage(
        !selectedClient.is_active
          ? "Utilizador reativado com sucesso."
          : "Utilizador desativado com sucesso."
      );
      setMessageType("success");
      await loadData();
    } catch (error) {
      setMessage(error?.message || "Erro ao atualizar estado do utilizador.");
      setMessageType("error");
    } finally {
      setSavingUserActive(false);
    }
  }

  async function toggleSelectedClientPasswordPermission() {
    if (!selectedClient) {
      setMessage("Seleciona um cliente deste dispositivo.");
      setMessageType("error");
      return;
    }

    setSavingPasswordPermission(true);
    setMessage("");

    try {
      const { error } = await supabase
        .from("profiles")
        .update({
          can_change_password: !Boolean(selectedClient.can_change_password),
        })
        .eq("id", selectedClient.id);

      if (error) throw error;

      setMessage(
        !selectedClient.can_change_password
          ? "Permissao para escolher nova password ativa."
          : "Permissao para escolher nova password removida."
      );
      setMessageType("success");
      await loadData();
    } catch (error) {
      setMessage(error?.message || "Erro ao atualizar permissão de password.");
      setMessageType("error");
    } finally {
      setSavingPasswordPermission(false);
    }
  }

  async function updateSelectedClientPassword() {
    if (!selectedClient) {
      setMessage("Seleciona um cliente deste dispositivo.");
      setMessageType("error");
      return;
    }

    if (passwordDraft.length < 8) {
      setMessage("A nova password deve ter pelo menos 8 caracteres.");
      setMessageType("error");
      return;
    }

    setSavingPasswordUpdate(true);
    setMessage("");

    try {
      const res = await fetch("/api/admin/update-user-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          user_id: selectedClient.id,
          password: passwordDraft,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        setMessage(data?.error || "Erro ao atualizar password.");
        setMessageType("error");
        return;
      }

      setPasswordDraft("");
      setMessage("Password atualizada com sucesso.");
      setMessageType("success");
      await loadData();
    } catch (error) {
      setMessage(error?.message || "Erro ao atualizar password.");
      setMessageType("error");
    } finally {
      setSavingPasswordUpdate(false);
    }
  }

  async function deleteSelectedClient() {
    if (!selectedClient) {
      setMessage("Seleciona um cliente deste dispositivo.");
      setMessageType("error");
      return;
    }

    const confirmed = window.confirm(
      `Remover totalmente o utilizador "${selectedClient.full_name}"?\n\nEsta ação vai apagar:\n- login\n- perfil\n- acessos a dispositivos\n- preferências de alertas\n\nNão pode ser revertida.`
    );

    if (!confirmed) return;

    setDeletingUser(true);
    setMessage("");

    try {
      const res = await fetch("/api/admin/delete-user", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          user_id: selectedClient.id,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        setMessage(data?.error || "Erro ao remover utilizador.");
        setMessageType("error");
        return;
      }

      setMessage("Utilizador removido totalmente com sucesso.");
      setMessageType("success");
      setSelectedClientId("");
      await loadData();
    } catch (error) {
      setMessage(error?.message || "Erro ao remover utilizador.");
      setMessageType("error");
    } finally {
      setDeletingUser(false);
    }
  }

  async function assignDevice() {
    if (!accessUserId || !selectedDevice) {
      setMessage("Seleciona utilizador e dispositivo.");
      setMessageType("error");
      return;
    }

    setSavingAccess(true);
    setMessage("");

    try {
      const existing = deviceAccess.find(
        (row) => row.user_id === accessUserId && row.device_id === selectedDevice
      );

      if (existing) {
        const { error } = await supabase
          .from("device_access")
          .update({
            can_view: true,
            can_edit: canEdit,
          })
          .eq("user_id", accessUserId)
          .eq("device_id", selectedDevice);

        if (error) throw error;

        setMessage("Acesso atualizado com sucesso.");
        setMessageType("success");
        await loadData();
        return;
      }

      const { error } = await supabase.from("device_access").insert({
        user_id: accessUserId,
        device_id: selectedDevice,
        can_view: true,
        can_edit: canEdit,
      });

      if (error) throw error;

      setMessage("Acesso atribuído com sucesso.");
      setMessageType("success");
      setSelectedClientId(accessUserId);
      await loadData();
    } catch (error) {
      setMessage(error?.message || "Erro ao atribuir ou atualizar acesso.");
      setMessageType("error");
    } finally {
      setSavingAccess(false);
    }
  }

  async function removeAccess(userId, deviceId) {
    setMessage("");

    try {
      const { error } = await supabase
        .from("device_access")
        .delete()
        .eq("user_id", userId)
        .eq("device_id", deviceId);

      if (error) throw error;

      setMessage("Acesso removido.");
      setMessageType("success");

      if (selectedClientId === userId) {
        setSelectedClientId("");
      }

      await loadData();
    } catch (error) {
      setMessage(error?.message || "Erro ao remover acesso.");
      setMessageType("error");
    }
  }

  async function toggleAlertSetting(user, deviceId, field, nextValue) {
    if (!user?.id || !deviceId) return;

    const key = `${user.id}_${deviceId}_${field}`;
    setSavingAlertKey(key);
    setMessage("");

    try {
      const existing = getUserAlertRow(user.id, deviceId);

      if (existing) {
        const { error } = await supabase
          .from("device_alert_recipients")
          .update({
            [field]: nextValue,
            email: user.email,
            name: user.full_name,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id);

        if (error) throw error;
      } else {
        const insertPayload = {
          user_id: user.id,
          device_id: deviceId,
          email: user.email,
          name: user.full_name,
          is_active: field === "is_active" ? nextValue : true,
          temp_alerts: field === "temp_alerts" ? nextValue : true,
          humidity_alerts: field === "humidity_alerts" ? nextValue : true,
          offline_alerts: field === "offline_alerts" ? nextValue : true,
          predictive_alerts: field === "predictive_alerts" ? nextValue : false,
          updated_at: new Date().toISOString(),
        };

        const { error } = await supabase
          .from("device_alert_recipients")
          .insert(insertPayload);

        if (error) throw error;
      }

      await loadData();
      setMessage("Preferência de alertas atualizada.");
      setMessageType("success");
    } catch (error) {
      setMessage(error?.message || "Erro ao atualizar alertas.");
      setMessageType("error");
    } finally {
      setSavingAlertKey("");
    }
  }

  async function saveDeviceConfig() {
    if (!selectedDeviceData || !selectedDevice) {
      setMessage("Seleciona um dispositivo.");
      setMessageType("error");
      return;
    }

    const nextDeviceId = deviceForm.device_id.trim();
    const values = {
      temp_low_c: parseNumber(deviceForm.temp_low_c),
      temp_high_c: parseNumber(deviceForm.temp_high_c),
      hum_low: parseNumber(deviceForm.hum_low),
      hum_high: parseNumber(deviceForm.hum_high),
      hyst_c: parseNumber(deviceForm.hyst_c),
      hyst_hum: parseNumber(deviceForm.hyst_hum),
      send_interval_s: parseNumber(deviceForm.send_interval_s),
      offline_alert_after_min: parseNumber(deviceForm.offline_alert_after_min),
      display_standby_min: parseNumber(deviceForm.display_standby_min),
    };

    if (
      !nextDeviceId ||
      !deviceForm.name.trim() ||
      !deviceForm.location.trim() ||
      Object.values(values).some((v) => v === null)
    ) {
      setMessage("Preenche todos os campos do dispositivo com valores válidos.");
      setMessageType("error");
      return;
    }

    if (!/^[A-Za-z0-9_-]{3,64}$/.test(nextDeviceId)) {
      setMessage(
        "O Device ID deve ter 3 a 64 caracteres e usar apenas letras, números, _ ou -."
      );
      setMessageType("error");
      return;
    }

    if (values.temp_low_c >= values.temp_high_c) {
      setMessage("A temperatura mínima deve ser inferior à máxima.");
      setMessageType("error");
      return;
    }

    if (values.hum_low >= values.hum_high) {
      setMessage("A humidade mínima deve ser inferior à máxima.");
      setMessageType("error");
      return;
    }

    if (values.hyst_c < 0 || values.hyst_hum < 0) {
      setMessage("A histerese não pode ser negativa.");
      setMessageType("error");
      return;
    }

    if (values.send_interval_s < 1 || values.send_interval_s > 15) {
      setMessage("O intervalo de envio deve estar entre 1 e 15 minutos.");
      setMessageType("error");
      return;
    }

    if (values.offline_alert_after_min < 1) {
      setMessage("A falha de comunicacao deve ser pelo menos 1 minuto.");
      setMessageType("error");
      return;
    }

    if (values.display_standby_min < 0) {
      setMessage("O standby do display não pode ser negativo.");
      setMessageType("error");
      return;
    }

    setSavingDevice(true);
    setMessage("");

    let targetDeviceId = selectedDevice;
    let deviceIdRenamed = false;

    try {
      if (nextDeviceId !== selectedDevice) {
        const confirmed = window.confirm(
          `Alterar o Device ID de "${selectedDevice}" para "${nextDeviceId}"?\n\n` +
            "O histórico, alertas e acessos serão mantidos. O dispositivo ficará sem sincronizar " +
            "até o firmware usar exatamente o novo ID."
        );

        if (!confirmed) {
          setSavingDevice(false);
          return;
        }

        const { data: renameResult, error: renameError } = await supabase.rpc(
          "rename_device_id",
          {
            p_current_device_id: selectedDevice,
            p_new_device_id: nextDeviceId,
          }
        );

        if (renameError) {
          throw new Error(
            renameError.message || "Não foi possível alterar o Device ID."
          );
        }

        targetDeviceId = renameResult?.device_id || nextDeviceId;
        deviceIdRenamed = true;
      }

      const currentConfig = selectedDeviceData.config || {};

      const newConfig = {
        ...currentConfig,
        temp_low_c: values.temp_low_c,
        temp_high_c: values.temp_high_c,
        hum_low: values.hum_low,
        hum_high: values.hum_high,
        hyst_c: values.hyst_c,
        hyst_hum: values.hyst_hum,
        send_interval_s: values.send_interval_s * 60,
        offline_alert_after_min: values.offline_alert_after_min,
        display_standby_min: values.display_standby_min,
        client_can_edit_technical: Boolean(deviceForm.client_can_edit_technical),
      };

      const { data, error } = await supabase
        .from("devices")
        .update({
          name: deviceForm.name.trim(),
          location: deviceForm.location.trim(),
          config: newConfig,
          config_version: Number(selectedDeviceData.config_version || 0) + 1,
          updated_at: new Date().toISOString(),
        })
        .eq("device_id", targetDeviceId)
        .select("*")
        .single();

      if (error || !data) {
        throw error || new Error("Erro ao guardar dispositivo.");
      }

      setDevices((prev) =>
        prev.map((item) =>
          item.device_id === selectedDevice || item.device_id === data.device_id
            ? { ...item, ...data }
            : item
        )
      );

      if (deviceIdRenamed) {
        setDeviceAccess((prev) =>
          prev.map((item) =>
            item.device_id === selectedDevice
              ? { ...item, device_id: targetDeviceId }
              : item
          )
        );
        setAlertRecipients((prev) =>
          prev.map((item) =>
            item.device_id === selectedDevice
              ? { ...item, device_id: targetDeviceId }
              : item
          )
        );
        setSelectedDevice(targetDeviceId);
      }

      setMessage(
        deviceIdRenamed
          ? `Device ID alterado para ${targetDeviceId}. Atualiza o DEVICE_ID no firmware antes do upload.`
          : "Configuração operacional guardada com sucesso."
      );
      setMessageType("success");
    } catch (error) {
      setMessage(
        deviceIdRenamed
          ? `O Device ID foi alterado para ${targetDeviceId}, mas a restante configuração não ficou guardada: ${
              error?.message || "erro desconhecido"
            }`
          : error?.message || "Erro ao guardar configuração do dispositivo."
      );
      setMessageType("error");
    } finally {
      setSavingDevice(false);
    }
  }

  async function setMaintenanceMode(durationMin) {
    if (!selectedDeviceData || !selectedDevice) {
      setMessage("Seleciona um dispositivo.");
      setMessageType("error");
      return;
    }

    setSavingMaintenance(true);
    setMessage("");

    try {
      const now = new Date();
      const activeUntil =
        durationMin > 0 ? new Date(now.getTime() + durationMin * 60000).toISOString() : null;
      const currentConfig = selectedDeviceData.config || {};
      const currentMaintenance = currentConfig.maintenance || {};
      const actor = profile?.id || profile?.email || "admin";
      const nextConfig = {
        ...currentConfig,
        maintenance: {
          maintenance_state: durationMin > 0 ? "ACTIVE" : "INACTIVE",
          active_until: activeUntil,
          started_at: durationMin > 0 ? now.toISOString() : currentMaintenance.started_at || null,
          ended_at: durationMin > 0 ? null : now.toISOString(),
          duration_min: durationMin > 0 ? durationMin : null,
          reason:
            durationMin > 0
              ? currentMaintenance.reason || "Intervenção técnica programada"
              : currentMaintenance.reason || "Intervenção técnica concluída",
          started_by: durationMin > 0 ? actor : currentMaintenance.started_by || null,
          ended_by: durationMin > 0 ? null : actor,
          source: "dashboard",
          notification_policy: {
            suppress_process_alarms: true,
            suppress_communication: false,
            suppress_component_health: false,
          },
        },
      };

      const maintenanceReason =
        durationMin > 0
          ? "Intervenção técnica programada"
          : "Intervenção técnica concluída";
      const { error: rpcError } = await supabase.rpc("sts_set_device_maintenance", {
        p_device_code: selectedDevice,
        p_duration_min: durationMin,
        p_reason: maintenanceReason,
        p_source: "dashboard",
      });
      const rpcUnavailable =
        rpcError && ["42883", "PGRST202", "PGRST204"].includes(String(rpcError.code || ""));
      if (rpcError && !rpcUnavailable) throw rpcError;

      if (!rpcError) {
        const { data: refreshed, error: refreshError } = await supabase
          .from("devices")
          .select("*")
          .eq("device_id", selectedDevice)
          .single();
        if (refreshError || !refreshed) {
          throw refreshError || new Error("Manutenção atualizada, mas não foi possível reler o dispositivo.");
        }
        setDevices((prev) =>
          prev.map((item) =>
            item.device_id === refreshed.device_id ? { ...item, ...refreshed } : item
          )
        );
        setMessage(
          durationMin > 0
            ? `Modo manutenção ativo por ${durationMin} minutos. Apenas notificações de processo são suprimidas; comunicação e diagnóstico continuam ativos.`
            : "Modo manutenção desativado."
        );
        setMessageType("success");
        return;
      }

      const { data, error } = await supabase
        .from("devices")
        .update({
          config: nextConfig,
          config_version: Number(selectedDeviceData.config_version || 0) + 1,
          updated_at: now.toISOString(),
        })
        .eq("device_id", selectedDevice)
        .select("*")
        .single();

      if (error || !data) {
        throw error || new Error("Erro ao atualizar modo manutenção.");
      }

      setDevices((prev) =>
        prev.map((item) =>
          item.device_id === data.device_id ? { ...item, ...data } : item
        )
      );

      setMessage(
        durationMin > 0
          ? `Modo manutenção ativo por ${durationMin} minutos. Apenas notificações de processo são suprimidas; comunicação e diagnóstico continuam ativos.`
          : "Modo manutenção desativado."
      );
      setMessageType("success");
    } catch (error) {
      setMessage(error?.message || "Erro ao atualizar modo manutenção.");
      setMessageType("error");
    } finally {
      setSavingMaintenance(false);
    }
  }

  if (loading) {
    return (
      <main style={styles.page}>
        <div style={styles.container}>
          <div style={styles.card}>
            <div style={styles.loadingText}>A carregar painel de administração...</div>
          </div>
        </div>
      </main>
    );
  }

  if (profile?.role !== "super_admin") {
    const title =
      accessState === "signed_out"
        ? "Sessão necessária"
        : accessState === "error"
        ? "Não foi possível abrir a administração"
        : "Acesso restrito";
    const description =
      accessState === "signed_out"
        ? "Estamos a encaminhar-te para o início de sessão."
        : accessState === "error"
        ? "O painel encontrou um problema ao validar a conta. Podes tentar novamente ou voltar à dashboard."
        : "Esta área está disponível apenas para contas super_admin.";

    return (
      <main style={styles.page}>
        <div style={styles.container}>
          <div style={styles.card}>
            <div style={styles.accessDeniedTitle}>{title}</div>
            <div style={styles.accessDeniedText}>{description}</div>
            {message ? <div style={styles.messageError}>{message}</div> : null}
            <div style={styles.topActions}>
              <button onClick={() => router.replace("/")} style={styles.secondaryButton}>
                Voltar à dashboard
              </button>
              <button onClick={() => loadData({ showLoader: true })} style={styles.secondaryButton}>
                Tentar novamente
              </button>
            </div>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main style={styles.page}>
      <div style={styles.container}>
        <div style={styles.headerBar}>
          <div style={styles.header}>
            <h1 style={{ ...styles.title, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              STS Admin {APP_VERSION_LABEL}
              <EnvironmentBadge />
            </h1>
            <div style={styles.versionBadge}>
              <FirmwareVersionBadge
                value={
                  selectedDeviceData?.firmware_version ||
                  selectedDeviceData?.config?.firmware_version ||
                  selectedDeviceData?.config?.fw_version ||
                  selectedDeviceData?.config?.firmware
                }
              />
            </div>
            <p style={styles.subtitle}>
              Centro técnico para clientes, dispositivos, acessos, alertas e configuração técnica
            </p>
          </div>

          <div style={styles.topActions}>
            {refreshing ? <div style={styles.refreshingText}>A atualizar...</div> : null}

            <button onClick={() => router.push("/")} style={styles.secondaryButton}>
              Dashboard
            </button>

            <button onClick={() => loadData()} style={styles.secondaryButton}>
              Atualizar
            </button>

            <button
              onClick={async () => {
                await supabase.auth.signOut();
                router.replace("/login");
              }}
              style={styles.secondaryButton}
            >
              Sair
            </button>
          </div>
        </div>

        {message ? (
          <div
            style={
              messageType === "error"
                ? styles.messageError
                : styles.messageSuccess
            }
          >
            {message}
          </div>
        ) : null}


        <section style={styles.workflowCard}>
          <div>
            <div style={styles.workflowTitle}>Fluxo recomendado</div>
            <div style={styles.workflowHint}>
              Usa esta página de cima para baixo: escolher dispositivo, criar ou selecionar cliente, atribuir acesso, configurar alertas e validar parâmetros.
            </div>
          </div>

          <div style={styles.workflowSteps}>
            <div style={styles.workflowStep}>
              <span style={styles.workflowNumber}>1</span>
              <strong style={styles.workflowStepTitle}>Dispositivo</strong>
              <small style={styles.workflowStepText}>Escolher equipamento ativo</small>
            </div>
            <div style={styles.workflowStep}>
              <span style={styles.workflowNumber}>2</span>
              <strong style={styles.workflowStepTitle}>Cliente</strong>
              <small style={styles.workflowStepText}>Criar ou escolher utilizador</small>
            </div>
            <div style={styles.workflowStep}>
              <span style={styles.workflowNumber}>3</span>
              <strong style={styles.workflowStepTitle}>Acessos</strong>
              <small style={styles.workflowStepText}>Permissões e alertas</small>
            </div>
            <div style={styles.workflowStep}>
              <span style={styles.workflowNumber}>4</span>
              <strong style={styles.workflowStepTitle}>Configuração</strong>
              <small style={styles.workflowStepText}>Limites e parâmetros técnicos</small>
            </div>
          </div>
        </section>

        
        <section style={styles.commandCenter}>
          <div>
            <div style={styles.commandEyebrow}>STS Cold Admin</div>
            <div style={styles.commandTitle}>Centro técnico operacional</div>
            <div style={styles.commandText}>
              Gestão centralizada de clientes, dispositivos, acessos, firmware, onboarding e diagnóstico.
            </div>
          </div>

          <div style={styles.commandGrid}>
            <div style={styles.commandItem}>
              <span>Clientes</span>
              <strong>Gestão e permissões</strong>
            </div>

            <div style={styles.commandItem}>
              <span>Dispositivos</span>
              <strong>Associação inteligente</strong>
            </div>

            <div style={styles.commandItem}>
              <span>Firmware</span>
              <strong>Preparado para OTA</strong>
            </div>

            <div style={styles.commandItem}>
              <span>Diagnóstico</span>
              <strong>Estado e comunicação</strong>
            </div>
          </div>
        </section>


        <section style={styles.adminProtectionCard}>
          <div>
            <div style={styles.adminProtectionTitle}>Conta principal protegida</div>
            <div style={styles.adminProtectionText}>
              O super_admin principal mantém permissões totais e não aparece por defeito na atribuição inicial de clientes.
            </div>
          </div>
          <div style={styles.adminProtectionBadge}>PROTEGIDO</div>
        </section>

        <section style={styles.card}>
          <div style={styles.sectionStep}>01</div><div style={styles.cardTitle}>Dispositivo em gestão</div><div style={styles.cardHint}>Escolhe o equipamento que queres configurar ou consultar.</div>

          <div style={styles.devicePickerGrid}>
            <div style={styles.devicePickerLeft}>
              <input
                type="text"
                placeholder="Pesquisar dispositivo, localização ou ID"
                value={deviceSearch}
                onChange={(e) => setDeviceSearch(e.target.value)}
                style={styles.input}
              />

              <select
                value={selectedDevice}
                onChange={(e) => setSelectedDevice(e.target.value)}
                style={styles.input}
              >
                <option value="">Escolher dispositivo</option>
                {filteredDevices.map((d) => (
                  <option key={d.device_id} value={d.device_id}>
                    {d.name ? `${d.name} (${d.device_id})` : d.device_id}
                  </option>
                ))}
              </select>

              <div style={styles.deviceQuickList}>
                {filteredDevices.length === 0 ? (
                  <div style={styles.emptyStateSmall}>Nenhum dispositivo encontrado.</div>
                ) : (
                  filteredDevices.map((d) => (
                    <button
                      key={d.device_id}
                      type="button"
                      onClick={() => setSelectedDevice(d.device_id)}
                      style={{
                        ...styles.deviceQuickItem,
                        ...(selectedDevice === d.device_id
                          ? styles.deviceQuickItemActive
                          : {}),
                      }}
                    >
                      <div style={styles.deviceQuickName}>
                        {d.name || d.device_id}
                      </div>
                      <div style={styles.deviceQuickMeta}>
                        {d.device_id} - {d.location || "Sem localização"}
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div style={styles.devicePickerRight}>
              {!selectedDeviceData ? (
                <div style={styles.emptyState}>
                  Seleciona um dispositivo para veres o resumo.
                </div>
              ) : (
                <div style={styles.selectedDeviceCard}>
                  <div style={styles.selectedDeviceTop}>
                    <div>
                      <div style={styles.selectedDeviceName}>
                        {selectedDeviceData.name || selectedDeviceData.device_id}
                      </div>
                      <div style={styles.meta}>
                        {selectedDeviceData.device_id}
                      </div>
                    </div>

                    <div style={styles.statusBadgeNeutral}>
                      {selectedDeviceData.status || "Sem estado"}
                    </div>
                  </div>

                  <div style={styles.selectedDeviceStats}>
                    <SmallStat
                      label="Localização"
                      value={selectedDeviceData.location || "-"}
                    />
                    <SmallStat
                      label="Última temperatura"
                      value={formatValue(
                        selectedDeviceData.last_temperature,
                        " °C"
                      )}
                    />
                    <SmallStat
                      label="Última humidade"
                      value={formatValue(
                        selectedDeviceData.last_humidity,
                        " %"
                      )}
                    />
                    <SmallStat
                      label="Last seen"
                      value={formatDateTime(selectedDeviceData.last_seen)}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        <div style={styles.topGrid}>
          <section style={styles.card}>
            <div style={styles.sectionStep}>02</div><div style={styles.cardTitle}>Clientes e utilizadores</div><div style={styles.cardHint}>Cria uma conta para acesso à plataforma STS.</div>

            <div style={styles.formGrid}>
              <input
                type="text"
                placeholder="Nome completo"
                value={newUser.full_name}
                onChange={(e) =>
                  setNewUser((prev) => ({
                    ...prev,
                    full_name: e.target.value,
                  }))
                }
                style={styles.input}
              />

              <input
                type="email"
                placeholder="Email"
                value={newUser.email}
                onChange={(e) =>
                  setNewUser((prev) => ({
                    ...prev,
                    email: e.target.value,
                  }))
                }
                style={styles.input}
              />

              <input
                type="text"
                placeholder="Password temporária"
                value={newUser.password}
                onChange={(e) =>
                  setNewUser((prev) => ({
                    ...prev,
                    password: e.target.value,
                  }))
                }
                style={styles.input}
              />

              <select
                value={newUser.role}
                onChange={(e) =>
                  setNewUser((prev) => ({
                    ...prev,
                    role: e.target.value,
                  }))
                }
                style={styles.input}
              >
                <option value="viewer">Só leitura</option>
                <option value="client_admin">Gestor do cliente</option>
              </select>
            </div>

            <div style={styles.actionsRow}>
              <button
                onClick={createUser}
                style={styles.primaryButton}
                disabled={creatingUser}
              >
                {creatingUser ? "A criar..." : "Clientes e utilizadores"}
              </button>
            </div>
          </section>

          <section style={styles.card}>
            <div style={styles.sectionStep}>03</div><div style={styles.cardTitle}>Associação de dispositivo</div><div style={styles.cardHint}>Liga o cliente ao dispositivo selecionado.</div>

            <div style={styles.formGrid}>
              <select
                value={accessUserId}
                onChange={(e) => setAccessUserId(e.target.value)}
                style={styles.input}
              >
                <option value="">Escolher cliente</option>
                {nonAdminUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name} ({u.email})
                  </option>
                ))}
              </select>

              <input
                type="text"
                value={
                  selectedDeviceData
                    ? `${selectedDeviceData.name || selectedDeviceData.device_id} (${selectedDeviceData.device_id})`
                    : ""
                }
                style={styles.input}
                disabled
                placeholder="Seleciona primeiro um dispositivo"
              />
            </div>

            <label style={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={canEdit}
                onChange={() => setCanEdit((prev) => !prev)}
              />
              <span>Permitir edição na dashboard</span>
            </label>

            <div style={styles.actionsRow}>
              <button
                onClick={assignDevice}
                style={styles.primaryButton}
                disabled={savingAccess || !selectedDevice}
              >
                {savingAccess ? "A guardar..." : "Associação de dispositivo"}
              </button>
            </div>
          </section>
        </div>

        <section style={styles.card}>
          <div style={styles.sectionStep}>04</div><div style={styles.cardTitle}>Clientes, permissões e alertas</div><div style={styles.cardHint}>Gere quem tem acesso, permissões e notificações deste dispositivo.</div>

          {!selectedDevice ? (
            <div style={styles.emptyState}>
              Seleciona primeiro um dispositivo.
            </div>
          ) : (
            <div style={styles.clientSectionGrid}>
              <div style={styles.clientListPanel}>
                <input
                  type="text"
                  placeholder="Pesquisar cliente por nome ou email"
                  value={clientSearch}
                  onChange={(e) => setClientSearch(e.target.value)}
                  style={styles.input}
                />

                {filteredSelectedDeviceClients.length === 0 ? (
                  <div style={styles.emptyStateSmall}>
                    Nenhum cliente encontrado para este dispositivo.
                  </div>
                ) : (
                  <div style={styles.clientCardList}>
                    {filteredSelectedDeviceClients.map((client) => (
                      <button
                        key={client.id}
                        type="button"
                        onClick={() => setSelectedClientId(client.id)}
                        style={{
                          ...styles.clientCard,
                          ...(selectedClientId === client.id
                            ? styles.clientCardActive
                            : {}),
                        }}
                      >
                        <div style={styles.clientCardTop}>
                          <div>
                            <div style={styles.clientCardName}>
                              {client.full_name}
                            </div>
                            <div style={styles.clientCardMeta}>
                              {client.email}
                            </div>
                          </div>

                          <div
                            style={{
                              ...styles.miniStatusBadge,
                              ...(client.is_active
                                ? styles.miniStatusBadgeActive
                                : styles.miniStatusBadgeInactive),
                            }}
                          >
                            {client.is_active ? "Ativo" : "Inativo"}
                          </div>
                        </div>

                        <div style={styles.clientCardBottom}>
                          <span style={styles.mutedTag}>{client.role}</span>
                          <span style={styles.mutedTag}>
                            {client.access?.can_edit ? "Com edição" : "Só leitura"}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div style={styles.clientDetailsPanel}>
                {!selectedClient ? (
                  <div style={styles.emptyState}>
                    Seleciona um cliente para gerir o utilizador e os alertas.
                  </div>
                ) : (
                  <>
                    <div style={styles.clientDetailsHeader}>
                      <div>
                        <div style={styles.selectedUserName}>
                          {selectedClient.full_name}
                        </div>
                        <div style={styles.meta}>{selectedClient.email}</div>
                      </div>

                      <div style={styles.clientActionRow}>
                        <button
                          onClick={toggleSelectedClientActive}
                          style={styles.smallActionButton}
                          disabled={savingUserActive}
                        >
                          {savingUserActive
                            ? "A atualizar..."
                            : selectedClient.is_active
                            ? "Desativar"
                            : "Reativar"}
                        </button>

                        <button
                          onClick={deleteSelectedClient}
                          style={styles.smallDangerButton}
                          disabled={deletingUser}
                        >
                          {deletingUser ? "A remover..." : "Remover"}
                        </button>
                      </div>
                    </div>

                    <div style={styles.clientMiniStats}>
                      <SmallStat label="Role atual" value={selectedClient.role} />
                      <SmallStat
                        label="Estado"
                        value={selectedClient.is_active ? "Ativo" : "Inativo"}
                      />
                      <SmallStat
                        label="Permissão"
                        value={
                          selectedDeviceClients.find((c) => c.id === selectedClient.id)
                            ?.access?.can_edit
                            ? "Com edição"
                            : "Só leitura"
                        }
                      />
                      <SmallStat
                        label="Password"
                        value={
                          selectedClient.can_change_password
                            ? "Pode alterar"
                            : "Bloqueada"
                        }
                      />
                    </div>

                    <div style={styles.compactPanel}>
                      <div style={styles.compactPanelTitle}>Role</div>
                      <div style={styles.inlineControls}>
                        <select
                          value={selectedClientRole}
                          onChange={(e) => setSelectedClientRole(e.target.value)}
                          style={styles.input}
                        >
                          <option value="viewer">Só leitura</option>
                          <option value="client_admin">Gestor do cliente</option>
                        </select>

                        <button
                          onClick={updateSelectedClientRole}
                          style={styles.primaryButton}
                          disabled={savingUserRole}
                        >
                          {savingUserRole ? "A guardar..." : "Guardar"}
                        </button>
                      </div>
                    </div>

                    <div style={styles.compactPanel}>
                      <div style={styles.compactPanelTitle}>Password</div>
                      <div style={styles.toggleWrap}>
                        <TogglePill
                          checked={Boolean(selectedClient.can_change_password)}
                          onClick={toggleSelectedClientPasswordPermission}
                          label={`Escolher nova password: ${
                            selectedClient.can_change_password ? "Sim" : "Não"
                          }`}
                          disabled={savingPasswordPermission}
                        />
                      </div>
                      {savingPasswordPermission ? (
                        <div style={styles.savingHint}>A guardar permissão...</div>
                      ) : null}
                      <div style={styles.inlineControls}>
                        <button
                          type="button"
                          onClick={() => setShowPasswordTools((prev) => !prev)}
                          style={styles.secondaryButton}
                        >
                          {showPasswordTools ? "Fechar" : "Definir password temporária"}
                        </button>
                      </div>
                      {showPasswordTools ? (
                        <div style={styles.inlineControls}>
                          <input
                            type="text"
                            placeholder="Nova password temporária"
                            value={passwordDraft}
                            onChange={(e) => setPasswordDraft(e.target.value)}
                            style={styles.input}
                          />
                          <button
                            onClick={updateSelectedClientPassword}
                            style={styles.primaryButton}
                            disabled={savingPasswordUpdate || passwordDraft.length < 8}
                          >
                            {savingPasswordUpdate ? "A guardar..." : "Atualizar"}
                          </button>
                        </div>
                      ) : null}
                    </div>

                    <div style={styles.compactPanel}>
                      <div style={styles.compactPanelTitle}>Alertas</div>
                      {(() => {
                        const alertRow = getUserAlertRow(selectedClient.id, selectedDevice);
                        const savingPrefix = `${selectedClient.id}_${selectedDevice}_`;

                        return (
                          <>
                            <div style={styles.toggleWrap}>
                              <TogglePill
                                checked={Boolean(alertRow?.is_active)}
                                onClick={() =>
                                  toggleAlertSetting(
                                    selectedClient,
                                    selectedDevice,
                                    "is_active",
                                    !Boolean(alertRow?.is_active)
                                  )
                                }
                                label={`Receber alertas: ${
                                  alertRow?.is_active ? "Sim" : "Não"
                                }`}
                              />

                              <TogglePill
                                checked={Boolean(alertRow?.temp_alerts)}
                                onClick={() =>
                                  toggleAlertSetting(
                                    selectedClient,
                                    selectedDevice,
                                    "temp_alerts",
                                    !Boolean(alertRow?.temp_alerts)
                                  )
                                }
                                label="Temperatura"
                                disabled={!alertRow?.is_active}
                              />

                              <TogglePill
                                checked={Boolean(alertRow?.humidity_alerts)}
                                onClick={() =>
                                  toggleAlertSetting(
                                    selectedClient,
                                    selectedDevice,
                                    "humidity_alerts",
                                    !Boolean(alertRow?.humidity_alerts)
                                  )
                                }
                                label="Humidade"
                                disabled={!alertRow?.is_active}
                              />

                              <TogglePill
                                checked={Boolean(alertRow?.offline_alerts)}
                                onClick={() =>
                                  toggleAlertSetting(
                                    selectedClient,
                                    selectedDevice,
                                    "offline_alerts",
                                    !Boolean(alertRow?.offline_alerts)
                                  )
                                }
                                label="Offline"
                                disabled={!alertRow?.is_active}
                              />

                              <TogglePill
                                checked={Boolean(alertRow?.predictive_alerts)}
                                onClick={() =>
                                  toggleAlertSetting(
                                    selectedClient,
                                    selectedDevice,
                                    "predictive_alerts",
                                    !Boolean(alertRow?.predictive_alerts)
                                  )
                                }
                                label="Preditivo"
                                disabled={!alertRow?.is_active}
                              />
                            </div>

                            {savingAlertKey.startsWith(savingPrefix) ? (
                              <div style={styles.savingHint}>
                                A guardar preferências...
                              </div>
                            ) : null}
                          </>
                        );
                      })()}
                    </div>

                    <div style={styles.compactPanel}>
                      <div style={styles.compactPanelTitle}>Acesso ao dispositivo</div>
                      <div style={styles.inlineControls}>
                        <button
                          style={styles.removeBtn}
                          onClick={() =>
                            removeAccess(selectedClient.id, selectedDevice)
                          }
                        >
                          Remover acesso
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </section>

        <section style={styles.card}>
          <div style={styles.sectionStep}>05</div>
          <div style={styles.cardTitle}>Configuração operacional</div><div style={styles.cardHint}>Define limites, localização e parâmetros de funcionamento.</div>

          {!selectedDeviceData ? (
            <div style={styles.emptyState}>
              Seleciona um dispositivo para editar a configuração.
            </div>
          ) : (
            <>
              <div style={styles.configSectionTitle}>Identificação</div>
              <div style={styles.configGrid}>
                <ConfigField
                  label="Device ID"
                  help="Identificador técnico único. Ao alterar, usa exatamente o mesmo valor em DEVICE_ID no firmware e faz novo upload."
                >
                  <input
                    type="text"
                    placeholder="SmartTempSystems_01"
                    value={deviceForm.device_id}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        device_id: e.target.value,
                      }))
                    }
                    style={styles.input}
                    spellCheck={false}
                    autoCapitalize="none"
                  />
                </ConfigField>

                <ConfigField
                  label="Nome do dispositivo"
                  help="Nome apresentado na dashboard, emails e área administrativa."
                >
                  <input
                    type="text"
                    placeholder="Nome do dispositivo"
                    value={deviceForm.name}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        name: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>

                <ConfigField
                  label="Localização"
                  help="Descrição do local físico onde o dispositivo está instalado."
                >
                  <input
                    type="text"
                    placeholder="Localização"
                    value={deviceForm.location}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        location: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>
              </div>

              <div style={styles.configSectionTitle}>Limites de temperatura</div>
              <div style={styles.configGrid}>
                <ConfigField
                  label="Temperatura mínima (°C)"
                  help="Abaixo deste valor, o sistema entra em alerta de temperatura baixa."
                >
                  <input
                    type="number"
                    step="0.1"
                    placeholder="Temp. mínima"
                    value={deviceForm.temp_low_c}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        temp_low_c: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>

                <ConfigField
                  label="Temperatura máxima (°C)"
                  help="Acima deste valor, o sistema entra em alerta de temperatura alta."
                >
                  <input
                    type="number"
                    step="0.1"
                    placeholder="Temp. máxima"
                    value={deviceForm.temp_high_c}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        temp_high_c: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>
              </div>

              <div style={styles.configSectionTitle}>Limites de humidade</div>
              <div style={styles.configGrid}>
                <ConfigField
                  label="Humidade mínima (%)"
                  help="Abaixo deste valor, o sistema entra em alerta de humidade baixa."
                >
                  <input
                    type="number"
                    step="1"
                    placeholder="Humidade mínima"
                    value={deviceForm.hum_low}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        hum_low: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>

                <ConfigField
                  label="Humidade máxima (%)"
                  help="Acima deste valor, o sistema entra em alerta de humidade alta."
                >
                  <input
                    type="number"
                    step="1"
                    placeholder="Humidade máxima"
                    value={deviceForm.hum_high}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        hum_high: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>
              </div>

              <div style={styles.configSectionTitle}>Parâmetros técnicos</div>
              <div style={styles.configGrid}>
                <ConfigField
                  label="Permissão do cliente"
                  help="Quando ativo, clientes com edição podem alterar histerese, intervalo de envio e standby do display."
                >
                  <button
                    type="button"
                    onClick={() =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        client_can_edit_technical: !prev.client_can_edit_technical,
                      }))
                    }
                    style={{
                      ...styles.togglePill,
                      ...(deviceForm.client_can_edit_technical
                        ? styles.togglePillActive
                        : styles.togglePillInactive),
                    }}
                  >
                    {deviceForm.client_can_edit_technical
                      ? "Cliente pode editar"
                      : "Apenas admin"}
                  </button>
                </ConfigField>

                <ConfigField
                  label="Histerese temperatura (°C)"
                  help="Margem da temperatura para evitar alertas repetidos quando o valor anda muito perto do limite."
                >
                  <input
                    type="number"
                    step="0.1"
                    placeholder="Histerese"
                    value={deviceForm.hyst_c}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        hyst_c: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>

                <ConfigField
                  label="Histerese humidade (%)"
                  help="Margem da humidade para evitar alertas repetidos quando o valor oscila junto ao limite."
                >
                  <input
                    type="number"
                    step="0.1"
                    placeholder="Histerese humidade"
                    value={deviceForm.hyst_hum}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        hyst_hum: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>

                <ConfigField
                  label="Intervalo de envio (min)"
                  help="Tempo entre cada envio de leitura do dispositivo para o backend."
                >
                  <input
                    type="number"
                    step="1"
                    placeholder="Intervalo de envio"
                    value={deviceForm.send_interval_s}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        send_interval_s: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>

                <ConfigField
                  label="Falha de comunicação (min)"
                  help="Minutos sem receber leituras até marcar falha de comunicação e disparar alerta offline."
                >
                  <input
                    type="number"
                    step="1"
                    min="1"
                    max="15"
                    placeholder="6"
                    value={deviceForm.offline_alert_after_min}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        offline_alert_after_min: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>

                <ConfigField
                  label="Standby do display (min)"
                  help="Minutos até o ecrã entrar em standby para poupança de energia."
                >
                  <input
                    type="number"
                    step="1"
                    placeholder="Standby display"
                    value={deviceForm.display_standby_min}
                    onChange={(e) =>
                      setDeviceForm((prev) => ({
                        ...prev,
                        display_standby_min: e.target.value,
                      }))
                    }
                    style={styles.input}
                  />
                </ConfigField>
              </div>

              <div style={styles.actionsRow}>
                <button
                  onClick={saveDeviceConfig}
                  style={styles.primaryButton}
                  disabled={savingDevice}
                >
                  {savingDevice ? "A guardar..." : "Guardar configuração"}
                </button>
              </div>
            </>
          )}
        </section>

        {selectedDeviceData ? (
          <>
          <section style={styles.card}>
            <div style={styles.sectionStep}>06</div><div style={styles.cardTitle}>Diagnóstico e suporte</div><div style={styles.cardHint}>Informação técnica rápida para suporte e validação.</div>

            <div style={styles.statsGrid}>
              <SmallStat label="Device ID" value={selectedDeviceData.device_id || "-"} />
              <SmallStat label="Nome" value={selectedDeviceData.name || "-"} />
              <SmallStat label="Localização" value={selectedDeviceData.location || "-"} />
              <SmallStat
                label="Firmware"
                value={
                  <FirmwareVersionBadge
                    value={
                      selectedDeviceData.firmware_version ||
                      selectedDeviceData.config?.firmware_version ||
                      selectedDeviceData.config?.fw_version ||
                      selectedDeviceData.config?.firmware
                    }
                  />
                }
              />
              <SmallStat label="Config version" value={selectedDeviceData.config_version ?? "-"} />
              <SmallStat label="Atualizada em" value={formatDateTime(selectedDeviceData.updated_at)} />
              <SmallStat label="Last seen" value={formatDateTime(selectedDeviceData.last_seen)} />
              <SmallStat label="Status raw" value={selectedDeviceData.status || "-"} />
              <SmallStat
                label="Última temp."
                value={formatValue(selectedDeviceData.last_temperature, " °C")}
              />
              <SmallStat
                label="Última hum."
                value={formatValue(selectedDeviceData.last_humidity, " %")}
              />
              <SmallStat
                label="Ambiente monitorizado temp."
                value={formatValue(selectedDeviceData.last_temperature, " °C")}
              />
              <SmallStat
                label="Ambiente monitorizado hum."
                value={formatValue(selectedDeviceData.last_humidity, " %")}
              />
              <SmallStat
                label="Interior dispositivo temp."
                value={
                  getInternalEnvironment(selectedDeviceData).sensor_ok
                    ? formatValue(getInternalEnvironment(selectedDeviceData).temperature, " °C")
                    : "Sensor indisponível"
                }
              />
              <SmallStat
                label="Interior dispositivo hum."
                value={
                  getInternalEnvironment(selectedDeviceData).sensor_ok
                    ? formatValue(getInternalEnvironment(selectedDeviceData).humidity, " %")
                    : "Sensor indisponível"
                }
              />
              <SmallStat
                label="Modo manutenção"
                value={formatMaintenanceRemaining(selectedDeviceData.config || {})}
              />
            </div>

            <div style={styles.maintenanceBox}>
              <div>
                <div style={styles.configSectionTitle}>Modo manutenção</div>
                <div style={styles.cardHint}>
                  Silencia alertas e emails durante testes, mantendo leituras e valores em tempo real.
                </div>
              </div>
              <div style={styles.actionsRow}>
                {[15, 30, 60].map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    style={styles.secondaryButton}
                    disabled={savingMaintenance}
                    onClick={() => setMaintenanceMode(minutes)}
                  >
                    {minutes === 60 ? "1h" : `${minutes} min`}
                  </button>
                ))}
                <button
                  type="button"
                  style={styles.dangerButton}
                  disabled={savingMaintenance || !isMaintenanceActive(selectedDeviceData.config || {})}
                  onClick={() => setMaintenanceMode(0)}
                >
                  Desativar
                </button>
              </div>
            </div>

            {(() => {
              const diagnostics = getCommunicationDiagnostics(selectedDeviceData);
              const quality = getWifiQuality(diagnostics.wifi_rssi);
              const okCount = Number(diagnostics.post_ok_count);
              const failCount = Number(diagnostics.post_fail_count);
              const totalPosts =
                (Number.isFinite(okCount) ? okCount : 0) +
                (Number.isFinite(failCount) ? failCount : 0);
              const successRate = totalPosts > 0 ? (okCount / totalPosts) * 100 : null;

              return (
                <div style={styles.communicationBox}>
                  <div style={styles.communicationHeader}>
                    <div>
                      <div style={styles.configSectionTitle}>Qualidade da ligação</div>
                      <div style={styles.cardHint}>
                        Valores reportados diretamente pelo dispositivo na última telemetria.
                      </div>
                    </div>
                    <div style={{ ...styles.wifiBadge, color: quality.color, borderColor: quality.color }}>
                      {quality.label}
                    </div>
                  </div>
                  <div style={styles.statsGrid}>
                    <SmallStat
                      label="Sinal Wi-Fi"
                      value={
                        Number.isFinite(Number(diagnostics.wifi_rssi))
                          ? `${diagnostics.wifi_rssi} dBm`
                          : "-"
                      }
                    />
                    <SmallStat label="Envios OK" value={formatCounter(diagnostics.post_ok_count)} />
                    <SmallStat label="Envios falhados" value={formatCounter(diagnostics.post_fail_count)} />
                    <SmallStat
                      label="Taxa de sucesso"
                      value={successRate === null ? "-" : `${successRate.toFixed(1)}%`}
                    />
                    <SmallStat label="Buffer pendente" value={formatCounter(diagnostics.buffer_count)} />
                    <SmallStat label="Descartadas do buffer" value={formatCounter(diagnostics.buffer_dropped_count)} />
                    <SmallStat label="Reconexões Wi-Fi" value={formatCounter(diagnostics.wifi_reconnect_count)} />
                    <SmallStat label="Último HTTP" value={formatCounter(diagnostics.last_http_status)} />
                    <SmallStat label="Reinícios" value={formatCounter(diagnostics.boot_count)} />
                    <SmallStat label="Motivo do reset" value={diagnostics.reset_reason || "-"} />
                    <SmallStat label="Heap livre" value={formatValue(diagnostics.free_heap, " B", 0)} />
                    <SmallStat label="Atualizado em" value={formatDateTime(diagnostics.updated_at)} />
                  </div>
                </div>
              );
            })()}

            <div style={styles.hardwareGrid}>
              {getHardwareComponentRows(selectedDeviceData).length ? (
                getHardwareComponentRows(selectedDeviceData).map((component) => (
                  <div
                    key={component.key}
                    style={{
                      ...styles.hardwareItem,
                      borderColor:
                        component.healthState === "HEALTHY"
                          ? "#14532d"
                          : component.healthState === "UNKNOWN"
                            ? "#334155"
                            : "#7f1d1d",
                    }}
                  >
                    <span style={styles.hardwareLabel}>{component.label}</span>
                    <strong
                      style={{
                        color:
                          component.healthState === "HEALTHY"
                            ? "#22c55e"
                            : component.healthState === "UNKNOWN"
                              ? "#94a3b8"
                              : "#ef4444",
                      }}
                    >
                      {component.healthState}
                    </strong>
                    <small style={styles.hardwareDetail}>
                      Confiança: {component.confidence}
                      {component.detail ? ` · ${component.detail}` : ""}
                    </small>
                  </div>
                ))
              ) : (
                <div style={styles.emptyState}>Sem diagnóstico de hardware recebido ainda.</div>
              )}
            </div>
          </section>
          </>
        ) : null}

        {selectedDeviceData ? (
          <>
          <section style={styles.card}>
          <div style={styles.sectionStep}>07</div>
        <section style={styles.v2Panel}>
          <div style={styles.cardHeader}>
            <div>
              <div style={styles.cardTitle}>Firmware, hardware e onboarding</div>
              <div style={styles.cardHint}>
                Preparação técnica da nova geração STS Cold.
              </div>
            </div>
          </div>

          <div style={styles.v2Grid}>
            <div style={styles.v2Item}>
              <span>Firmware</span>
              <strong>A definir</strong>
            </div>

            <div style={styles.v2Item}>
              <span>Hardware</span>
              <strong>Revisão futura</strong>
            </div>

            <div style={styles.v2Item}>
              <span>QR Pairing</span>
              <strong>Preparado</strong>
            </div>

            <div style={styles.v2Item}>
              <span>Diagnóstico</span>
              <strong>Sensor e comunicação</strong>
            </div>

            <div style={styles.v2Item}>
              <span>OTA</span>
              <strong>Estrutura preparada</strong>
            </div>

            <div style={styles.v2Item}>
              <span>Estado V2</span>
              <strong>Pronto para evolução</strong>
            </div>
          </div>
        </section>
        </section>

        <section style={styles.card}>
            <div style={styles.sectionStep}>08</div><div style={styles.cardTitle}>Configuração raw / debug</div><div style={styles.cardHint}>JSON técnico guardado na base de dados.</div>

            <div style={styles.rawConfigWrap}>
              <pre style={styles.rawConfig}>
                {JSON.stringify(selectedDeviceData.config || {}, null, 2)}
              </pre>
            </div>
          </section>
          </>
        ) : null}
      </div>
    </main>
  );
}

const styles = {

  systemAdminNote: {
    marginTop: "8px",
    color: "#94a3b8",
    fontSize: "12px",
    lineHeight: 1.4,
    fontWeight: 700,
  },

  adminProtectionCard: {
    background: "linear-gradient(135deg, rgba(15,23,42,0.94), rgba(19,32,58,0.84))",
    border: "1px solid #243b63",
    borderRadius: "22px",
    padding: "16px 18px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "14px",
    flexWrap: "wrap",
  },

  adminProtectionTitle: {
    color: "#f8fafc",
    fontSize: "15px",
    fontWeight: 900,
    marginBottom: "4px",
  },

  adminProtectionText: {
    color: "#94a3b8",
    fontSize: "12px",
    lineHeight: 1.45,
    fontWeight: 700,
  },

  adminProtectionBadge: {
    border: "1px solid #243b63",
    background: "#13203a",
    color: "#93c5fd",
    borderRadius: "999px",
    padding: "7px 10px",
    fontSize: "11px",
    fontWeight: 900,
    letterSpacing: "0.05em",
  },


  versionBadge: {
    display: "inline-flex",
    marginTop: "10px",
    border: "1px solid #243b63",
    background: "#13203a",
    color: "#93c5fd",
    borderRadius: "999px",
    padding: "6px 10px",
    fontSize: "11px",
    fontWeight: 900,
    letterSpacing: "0.04em",
  },

  commandCenter: {
    background: "linear-gradient(135deg, rgba(15,23,42,0.96), rgba(12,20,36,0.96))",
    border: "1px solid #223047",
    borderRadius: "24px",
    padding: "22px",
    display: "grid",
    gridTemplateColumns: "minmax(0,1fr) minmax(340px,1fr)",
    gap: "18px",
    alignItems: "center",
  },

  commandEyebrow: {
    fontSize: "11px",
    fontWeight: 900,
    color: "#93c5fd",
    textTransform: "uppercase",
    letterSpacing: "0.12em",
    marginBottom: "8px",
  },

  commandTitle: {
    fontSize: "24px",
    fontWeight: 900,
    color: "#f8fafc",
    marginBottom: "8px",
    letterSpacing: "-0.03em",
  },

  commandText: {
    fontSize: "13px",
    lineHeight: 1.5,
    color: "#cbd5e1",
    fontWeight: 700,
  },

  commandGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2,minmax(0,1fr))",
    gap: "10px",
  },

  commandItem: {
    background: "#0f172a",
    border: "1px solid #223047",
    borderRadius: "16px",
    padding: "14px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    color: "#e5edf7",
    fontWeight: 800,
    fontSize: "13px",
  },

  v2Panel: {
    background: "rgba(17,24,39,0.92)",
    border: "1px solid #223047",
    borderRadius: "24px",
    padding: "20px",
    marginBottom: "20px",
  },

  v2Grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))",
    gap: "12px",
  },

  v2Item: {
    background: "#0f172a",
    border: "1px solid #223047",
    borderRadius: "16px",
    padding: "14px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    color: "#e5edf7",
    fontSize: "13px",
    fontWeight: 800,
  },

  page: {
    minHeight: "100vh",
    background: "#0b1220",
    padding: "24px",
    color: "#e5edf7",
  },

  container: {
    maxWidth: "1360px",
    margin: "0 auto",
    display: "flex",
    flexDirection: "column",
    gap: "18px",
  },

  headerBar: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: "16px",
    flexWrap: "wrap",
  },

  header: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },

  title: {
    margin: 0,
    fontSize: "30px",
    fontWeight: 800,
    color: "#f8fafc",
  },

  subtitle: {
    margin: 0,
    color: "#94a3b8",
    fontSize: "14px",
  },

  topActions: {
    display: "flex",
    gap: "10px",
    flexWrap: "wrap",
    alignItems: "center",
  },

  refreshingText: {
    fontSize: "13px",
    color: "#93c5fd",
    fontWeight: 700,
  },

  topGrid: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: "18px",
  },

  secondaryButton: {
    border: "1px solid #334155",
    background: "#111c2e",
    color: "#cbd5e1",
    borderRadius: "12px",
    padding: "12px 16px",
    cursor: "pointer",
    fontWeight: 700,
    fontSize: "14px",
  },

  dangerButton: {
    border: "1px solid #7f1d1d",
    background: "#3f1218",
    color: "#fecaca",
    borderRadius: "12px",
    padding: "12px 16px",
    cursor: "pointer",
    fontWeight: 800,
    fontSize: "14px",
  },

  primaryButton: {
    border: "1px solid #2563eb",
    background: "linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)",
    color: "#ffffff",
    borderRadius: "12px",
    padding: "12px 16px",
    cursor: "pointer",
    fontWeight: 800,
    fontSize: "14px",
  },

  smallActionButton: {
    border: "1px solid #475569",
    background: "#0f172a",
    color: "#e2e8f0",
    borderRadius: "10px",
    padding: "9px 12px",
    cursor: "pointer",
    fontWeight: 700,
    fontSize: "12px",
  },

  smallDangerButton: {
    border: "1px solid #b91c1c",
    background: "#7f1d1d",
    color: "#fff",
    borderRadius: "10px",
    padding: "9px 12px",
    cursor: "pointer",
    fontWeight: 700,
    fontSize: "12px",
  },

  disabledButton: {
    opacity: 0.55,
    cursor: "not-allowed",
  },

  maintenanceBox: {
    marginTop: "18px",
    border: "1px solid #243b63",
    borderRadius: "16px",
    padding: "16px",
    background: "#0f172a",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "14px",
    flexWrap: "wrap",
  },

  communicationBox: {
    marginTop: "16px",
    border: "1px solid #243b63",
    borderRadius: "16px",
    padding: "16px",
    background: "#0b1220",
  },

  communicationHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    flexWrap: "wrap",
    marginBottom: "14px",
  },

  wifiBadge: {
    border: "1px solid",
    borderRadius: "999px",
    padding: "7px 11px",
    fontSize: "12px",
    fontWeight: 900,
  },

  hardwareGrid: {
    marginTop: "16px",
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
    gap: "12px",
  },

  hardwareItem: {
    border: "1px solid #334155",
    borderRadius: "14px",
    padding: "13px",
    background: "#0b1220",
    display: "grid",
    gap: "6px",
  },

  hardwareLabel: {
    color: "#cbd5e1",
    fontSize: "12px",
    fontWeight: 800,
  },

  hardwareDetail: {
    color: "#64748b",
    fontSize: "11px",
    lineHeight: 1.4,
  },

  card: {
    background: "#111827",
    border: "1px solid #1f2937",
    borderRadius: "20px",
    padding: "18px",
  },


  cardHint: {
    marginTop: "4px",
    color: "#94a3b8",
    fontSize: "13px",
    lineHeight: 1.4,
    fontWeight: 600,
  },

  sectionStep: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "32px",
    height: "32px",
    borderRadius: "999px",
    background: "#13203a",
    color: "#93c5fd",
    border: "1px solid #243b63",
    fontSize: "12px",
    fontWeight: 900,
    marginBottom: "10px",
  },

  workflowCard: {
    background: "linear-gradient(135deg, rgba(15,23,42,0.96), rgba(17,24,39,0.94))",
    border: "1px solid #223047",
    borderRadius: "24px",
    padding: "20px",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(420px, 1.35fr)",
    gap: "18px",
    alignItems: "center",
  },

  workflowTitle: {
    fontSize: "18px",
    fontWeight: 900,
    color: "#f8fafc",
    letterSpacing: "-0.02em",
  },

  workflowHint: {
    marginTop: "6px",
    color: "#94a3b8",
    fontSize: "13px",
    lineHeight: 1.5,
    fontWeight: 600,
  },

  workflowSteps: {
    display: "grid",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    gap: "10px",
  },


  workflowNumber: {
    width: "24px",
    height: "24px",
    borderRadius: "999px",
    background: "#1d4ed8",
    color: "#ffffff",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: "11px",
    fontWeight: 900,
    marginBottom: "4px",
  },

  workflowStepTitle: {
    color: "#f8fafc",
    fontSize: "13px",
    fontWeight: 900,
  },

  workflowStepText: {
    color: "#94a3b8",
    fontSize: "11px",
    lineHeight: 1.35,
    fontWeight: 700,
  },

  workflowStep: {
    background: "#0f172a",
    border: "1px solid #223047",
    borderRadius: "16px",
    padding: "13px",
    display: "flex",
    flexDirection: "column",
    gap: "5px",
    minWidth: 0,
  },

  cardTitle: {
    fontSize: "18px",
    fontWeight: 800,
    marginBottom: "12px",
    color: "#f8fafc",
  },

  loadingText: {
    color: "#cbd5e1",
    fontSize: "14px",
    fontWeight: 700,
  },

  accessDeniedTitle: {
    color: "#f8fafc",
    fontSize: "22px",
    fontWeight: 900,
    marginBottom: "8px",
  },

  accessDeniedText: {
    color: "#cbd5e1",
    fontSize: "14px",
    lineHeight: 1.6,
    marginBottom: "14px",
  },

  messageSuccess: {
    background: "#0f172a",
    border: "1px solid #1f3b2a",
    color: "#86efac",
    borderRadius: "14px",
    padding: "12px 14px",
    fontWeight: 700,
  },

  messageError: {
    background: "#2a1316",
    border: "1px solid #4b1f24",
    color: "#fecaca",
    borderRadius: "14px",
    padding: "12px 14px",
    fontWeight: 700,
  },

  input: {
    width: "100%",
    border: "1px solid #253246",
    background: "#0a1322",
    color: "#f8fafc",
    borderRadius: "12px",
    padding: "12px 14px",
    fontSize: "14px",
    outline: "none",
    minHeight: "44px",
    boxSizing: "border-box",
  },

  formGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
    gap: "12px",
  },

  actionsRow: {
    marginTop: "14px",
    display: "flex",
    gap: "12px",
    flexWrap: "wrap",
  },

  checkboxRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    marginTop: "14px",
    fontSize: "14px",
    color: "#cbd5e1",
  },

  emptyState: {
    background: "#0f172a",
    border: "1px dashed #334155",
    color: "#94a3b8",
    borderRadius: "16px",
    padding: "18px",
    fontSize: "14px",
  },

  emptyStateSmall: {
    color: "#94a3b8",
    fontSize: "13px",
    lineHeight: 1.5,
  },

  devicePickerGrid: {
    display: "grid",
    gridTemplateColumns: "390px 1fr",
    gap: "16px",
  },

  devicePickerLeft: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },

  devicePickerRight: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  },

  deviceQuickList: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    maxHeight: "330px",
    overflowY: "auto",
    paddingRight: "4px",
  },

  deviceQuickItem: {
    textAlign: "left",
    background: "#0f172a",
    border: "1px solid #1e293b",
    borderRadius: "12px",
    padding: "11px 12px",
    cursor: "pointer",
    color: "#e5edf7",
  },

  deviceQuickItemActive: {
    border: "1px solid #3b82f6",
    background: "#132033",
    boxShadow: "0 0 0 1px rgba(59,130,246,0.25) inset",
  },

  deviceQuickName: {
    fontSize: "14px",
    fontWeight: 800,
    color: "#f8fafc",
  },

  deviceQuickMeta: {
    fontSize: "12px",
    color: "#94a3b8",
    marginTop: "4px",
  },

  selectedDeviceCard: {
    background: "#0f172a",
    border: "1px solid #1e293b",
    borderRadius: "16px",
    padding: "16px",
  },

  selectedDeviceTop: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: "12px",
    flexWrap: "wrap",
    marginBottom: "14px",
  },

  selectedDeviceName: {
    fontSize: "18px",
    fontWeight: 800,
    color: "#f8fafc",
  },

  selectedDeviceStats: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
    gap: "10px",
  },

  statusBadgeNeutral: {
    borderRadius: "999px",
    padding: "6px 12px",
    fontSize: "12px",
    fontWeight: 800,
    whiteSpace: "nowrap",
    background: "#111c2e",
    border: "1px solid #334155",
    color: "#cbd5e1",
  },

  clientSectionGrid: {
    display: "grid",
    gridTemplateColumns: "370px 1fr",
    gap: "16px",
    alignItems: "start",
  },

  clientListPanel: {
    background: "#0f172a",
    border: "1px solid #1e293b",
    borderRadius: "16px",
    padding: "14px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },

  clientCardList: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    maxHeight: "420px",
    overflowY: "auto",
    paddingRight: "4px",
  },

  clientCard: {
    textAlign: "left",
    background: "#0b1220",
    border: "1px solid #223047",
    borderRadius: "12px",
    padding: "12px",
    cursor: "pointer",
    color: "#e5edf7",
  },

  clientCardActive: {
    border: "1px solid #3b82f6",
    background: "#132033",
    boxShadow: "0 0 0 1px rgba(59,130,246,0.25) inset",
  },

  clientCardTop: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: "10px",
  },

  clientCardName: {
    fontSize: "14px",
    fontWeight: 800,
    color: "#f8fafc",
  },

  clientCardMeta: {
    fontSize: "12px",
    color: "#94a3b8",
    marginTop: "3px",
  },

  clientCardBottom: {
    display: "flex",
    gap: "8px",
    flexWrap: "wrap",
    marginTop: "10px",
  },

  mutedTag: {
    fontSize: "11px",
    fontWeight: 700,
    color: "#cbd5e1",
    border: "1px solid #334155",
    background: "#111c2e",
    borderRadius: "999px",
    padding: "5px 8px",
  },

  miniStatusBadge: {
    borderRadius: "999px",
    padding: "5px 8px",
    fontSize: "11px",
    fontWeight: 800,
    whiteSpace: "nowrap",
  },

  miniStatusBadgeActive: {
    background: "#0f3b22",
    border: "1px solid #22c55e",
    color: "#bbf7d0",
  },

  miniStatusBadgeInactive: {
    background: "#3f1d1d",
    border: "1px solid #ef4444",
    color: "#fecaca",
  },

  clientDetailsPanel: {
    background: "#0f172a",
    border: "1px solid #1e293b",
    borderRadius: "16px",
    padding: "16px",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  },

  clientDetailsHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: "12px",
    flexWrap: "wrap",
  },

  clientActionRow: {
    display: "flex",
    gap: "8px",
    flexWrap: "wrap",
  },

  selectedUserName: {
    fontSize: "18px",
    fontWeight: 800,
    color: "#f8fafc",
  },

  clientMiniStats: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
    gap: "10px",
  },

  compactPanel: {
    background: "#0b1220",
    border: "1px solid #1e293b",
    borderRadius: "14px",
    padding: "14px",
  },

  compactPanelTitle: {
    fontSize: "13px",
    fontWeight: 800,
    color: "#e2e8f0",
    marginBottom: "10px",
  },

  inlineControls: {
    display: "flex",
    gap: "10px",
    flexWrap: "wrap",
    alignItems: "center",
  },

  statsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
    gap: "10px",
  },

  smallStat: {
    background: "#0f172a",
    border: "1px solid #1e293b",
    borderRadius: "14px",
    padding: "14px",
    minWidth: 0,
  },

  smallStatLabel: {
    fontSize: "12px",
    color: "#8fa1b9",
    fontWeight: 700,
    marginBottom: "7px",
  },

  smallStatValue: {
    fontSize: "14px",
    fontWeight: 800,
    color: "#f8fafc",
    wordBreak: "break-word",
    overflowWrap: "anywhere",
  },

  alertsBoxLarge: {
    background: "#0b1220",
    border: "1px solid #1e293b",
    borderRadius: "14px",
    padding: "14px",
  },

  toggleWrap: {
    display: "flex",
    gap: "10px",
    flexWrap: "wrap",
  },

  togglePill: {
    borderRadius: "999px",
    padding: "10px 12px",
    fontSize: "12px",
    fontWeight: 800,
    cursor: "pointer",
    transition: "all 0.15s ease",
  },

  togglePillActive: {
    background: "#0f3b22",
    border: "1px solid #22c55e",
    color: "#bbf7d0",
  },

  togglePillInactive: {
    background: "#1f2937",
    border: "1px solid #334155",
    color: "#cbd5e1",
  },

  savingHint: {
    marginTop: "10px",
    fontSize: "12px",
    color: "#93c5fd",
    fontWeight: 700,
  },

  configSectionTitle: {
    marginTop: "18px",
    marginBottom: "12px",
    fontSize: "14px",
    fontWeight: 800,
    color: "#cbd5e1",
    letterSpacing: "0.02em",
  },

  configGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
    gap: "14px",
  },

  configField: {
    background: "linear-gradient(135deg, #111827, #0f172a)",
    border: "1px solid #24324a",
    borderRadius: "16px",
    padding: "16px",
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.04)",
  },

  configFieldLabel: {
    fontSize: "13px",
    fontWeight: 800,
    color: "#e2e8f0",
    marginBottom: "10px",
  },

  fieldHelp: {
    fontSize: "12px",
    color: "#8fa1b9",
    lineHeight: 1.5,
    marginTop: "8px",
  },

  rawConfigWrap: {
    background: "#0b1220",
    border: "1px solid #1f2937",
    borderRadius: "14px",
    padding: "16px",
    overflow: "hidden",
  },

  rawConfig: {
    margin: 0,
    color: "#e2e8f0",
    fontSize: "13px",
    lineHeight: 1.55,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  },

  removeBtn: {
    background: "#7f1d1d",
    border: "1px solid #b91c1c",
    padding: "8px 10px",
    borderRadius: "8px",
    color: "#fff",
    cursor: "pointer",
    fontSize: "12px",
    fontWeight: 700,
  },

  meta: {
    fontSize: "12px",
    color: "#94a3b8",
    marginTop: "4px",
  },
};



