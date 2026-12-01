import { Box, Button, Chip, Dialog, DialogContent, InputAdornment, TextField, Typography } from "@mui/material";
import type { FieldProps } from "@rjsf/utils";
import { useState } from "react";
import { FileBrowser } from "../FileBrowser";

type CustomProps = {
  multiple?: boolean;
  type?: "file" | "directory" | "mixed";
  initialPath?: string;
  refField?: string;
};

export const ServerPathField = ({
  uiSchema,
  schema,
  onChange,
  formData,
  label,
  required,
  registry,
  disabled,
  readonly,
}: FieldProps) => {
  const [open, setOpen] = useState(false);
  const { customProps } = uiSchema as { customProps: CustomProps };
  const { title, description } = schema;
  const { multiple = false, type = "mixed", initialPath: initialPathFromUi, refField } = customProps || {};

  const { formContext } = registry;
  const formState = (formContext?.formData || {}) as Record<string, unknown>;

  const getInitialPath = (): string => {
    if (!multiple && typeof formData === "string" && formData.trim()) {
      if (formData.startsWith("webdav://") || formData.startsWith("/") || /^[a-zA-Z]:/.test(formData)) {
        return formData;
      }
    }
    if (refField && formState[refField]) {
      const refVal = formState[refField];
      if (Array.isArray(refVal) && typeof refVal[0] === "string" && refVal[0]) {
        return refVal[0];
      }
      if (typeof refVal === "string" && refVal.trim()) {
        return refVal;
      }
    }
    const firstMedia = Array.isArray(formState.media_paths) ? formState.media_paths[0] : formState.media_path;
    if (typeof firstMedia === "string" && firstMedia.trim()) {
      return firstMedia;
    }
    return initialPathFromUi || ".";
  };

  const handleSelect = (paths: string[]) => {
    if (multiple) {
      const existing = Array.isArray(formData) ? (formData as string[]) : [];
      const merged = Array.from(new Set([...existing, ...paths.filter(Boolean)]));
      onChange(merged);
    } else {
      onChange(paths[0] || "");
    }
    setOpen(false);
  };

  const listValue = Array.isArray(formData) ? (formData as string[]) : [];
  const strValue = typeof formData === "string" ? formData : "";

  return (
    <>
      {title && (
        <Typography variant="subtitle1" component="label" sx={{ fontWeight: 500, mb: 0.5, display: "block" }}>
          {title}
          {required && <span style={{ color: "error.main" }}> *</span>}
        </Typography>
      )}
      {description && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {description}
        </Typography>
      )}

      {multiple ? (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, alignItems: "center" }}>
            {listValue.length === 0 ? (
              <Typography variant="caption" color="text.disabled">
                尚未选择目录
              </Typography>
            ) : (
              listValue.map((item) => (
                <Chip
                  key={item}
                  size="small"
                  label={item}
                  onDelete={
                    disabled || readonly ? undefined : () => onChange(listValue.filter((entry) => entry !== item))
                  }
                  sx={{ fontFamily: "monospace", fontSize: "0.75rem" }}
                />
              ))
            )}
          </Box>
          <Box>
            <Button size="small" variant="outlined" onClick={() => setOpen(true)} disabled={disabled || readonly}>
              + 选择{type === "file" ? "文件" : type === "directory" ? "目录" : "路径"}
            </Button>
          </Box>
        </Box>
      ) : (
        <TextField
          label={label}
          value={strValue}
          onChange={(e) => onChange(e.target.value)}
          required={required}
          disabled={disabled || readonly}
          fullWidth
          slotProps={{
            input: {
              className: "mono",
              endAdornment: (
                <InputAdornment position="end">
                  <Button onClick={() => setOpen(true)} disabled={disabled || readonly}>
                    选择{type === "file" ? "文件" : type === "directory" ? "目录" : "路径"}
                  </Button>
                </InputAdornment>
              ),
            },
          }}
        />
      )}

      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="md" fullWidth>
        <DialogContent>
          <Box sx={{ pt: 1 }}>
            <FileBrowser
              initialPath={getInitialPath()}
              onSelect={handleSelect}
              allowMultiple={multiple}
              selectionType={type}
            />
          </Box>
        </DialogContent>
      </Dialog>
    </>
  );
};
