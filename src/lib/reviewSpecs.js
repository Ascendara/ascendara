import { formatGpuRenderer } from "@/lib/gpuRenderer";

// The PC specs a member can share with their reviews, in display order
export const REVIEW_SPEC_FIELDS = ["os", "cpu", "gpu", "ram"];

// Matches the API's limit for each field
export const REVIEW_SPEC_MAX_LENGTH = 100;

const isUnknown = value => !value || value === "Unknown";

// The GPU as the renderer reports it, for when the system read finds none
export const webglGpuName = () => {
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    const debugInfo = context?.getExtension("WEBGL_debug_renderer_info");
    if (!debugInfo) return null;
    return formatGpuRenderer(context.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL));
  } catch (error) {
    console.warn("[reviewSpecs] Couldn't read the GPU from WebGL.", error);
    return null;
  }
};

// "Windows_NT 10.0.26100" reads better as "Windows 11"
const friendlyOs = specs => {
  const build = Number(String(specs?.osRelease || "").split(".")[2]);
  switch (specs?.platform) {
    case "win32":
      return build >= 22000 ? "Windows 11" : "Windows 10";
    case "darwin":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return isUnknown(specs?.os) ? "" : specs.os;
  }
};

// This PC's specs, read fresh, as { os, cpu, gpu, ram } strings ("" if unknown)
export const readLocalReviewSpecs = async () => {
  const specs = (await window.electron?.fetchSystemSpecs?.().catch(() => null)) || {};
  const gpu = isUnknown(specs.gpu) ? webglGpuName() : specs.gpu;
  return {
    os: friendlyOs(specs),
    cpu: isUnknown(specs.cpu) ? "" : specs.cpu.trim(),
    gpu: gpu || "",
    ram: isUnknown(specs.ram) ? "" : specs.ram,
  };
};

// Trimmed copies of the fields, ready to send
export const tidyReviewSpecs = specs =>
  Object.fromEntries(
    REVIEW_SPEC_FIELDS.map(field => [
      field,
      String(specs?.[field] || "")
        .replace(/\s+/g, " ")
        .trim(),
    ])
  );

export const hasAnyReviewSpec = specs =>
  REVIEW_SPEC_FIELDS.some(field => String(specs?.[field] || "").trim());
