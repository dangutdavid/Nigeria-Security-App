const colors = {
  light: {
    text: "#1A1A2E",
    tint: "#1B5E3B",

    background: "#F4F6F8",
    foreground: "#1A1A2E",

    card: "#FFFFFF",
    cardForeground: "#1A1A2E",

    primary: "#1B5E3B",
    primaryDark: "#0D3D22",
    primaryForeground: "#FFFFFF",

    secondary: "#C8960C",
    secondaryForeground: "#000000",

    muted: "#EDF0F3",
    mutedForeground: "#5B6878",

    accent: "#FFF8E8",
    accentForeground: "#C8960C",

    destructive: "#C0392B",
    destructiveForeground: "#FFFFFF",

    warning: "#E67E22",
    warningForeground: "#FFFFFF",
    warningLight: "#FEF3E2",

    success: "#27AE60",
    successForeground: "#FFFFFF",
    successLight: "#E8F8EE",

    info: "#2C7BE5",
    infoForeground: "#FFFFFF",
    infoLight: "#E8F1FD",

    // Status colours dark enough to be read as small text on white or on
    // their own pale tint (at least 4.5:1). The plain status colours above
    // stay for fills, icons and bars.
    warningText: "#B45309",
    successText: "#1A7A43",
    secondaryText: "#8A6500",
    infoText: "#1D5FBF",

    border: "#DDE2E7",
    input: "#DDE2E7",

    fatal: "#8B0000",
    fatalLight: "#FDEAEA",
    serious: "#E67E22",
    seriousLight: "#FEF3E2",
    minor: "#27AE60",
    minorLight: "#E8F8EE",
    property: "#5B6878",
    propertyLight: "#EDF0F3",
  },

  dark: {
    text: "#E8EDF2",
    // tint is for text and icons, primary for fills under white text.
    tint: "#4CC38A",

    background: "#0F1923",
    foreground: "#E8EDF2",

    card: "#1A2636",
    cardForeground: "#E8EDF2",

    primary: "#26804F",
    primaryDark: "#1B5E3B",
    primaryForeground: "#FFFFFF",

    secondary: "#D4A017",
    secondaryForeground: "#000000",

    muted: "#1E2D3E",
    mutedForeground: "#8A9BB0",

    accent: "#2A2210",
    accentForeground: "#D4A017",

    // destructive is for fills under white text, fatal for text and icons.
    destructive: "#CF3A3A",
    destructiveForeground: "#FFFFFF",

    warning: "#F0932B",
    warningForeground: "#FFFFFF",
    warningLight: "#2A1A08",

    success: "#2ECC71",
    successForeground: "#FFFFFF",
    successLight: "#0E2318",

    info: "#4A9EFF",
    infoForeground: "#FFFFFF",
    infoLight: "#0D1E35",

    // On dark surfaces the plain status colours already read as text.
    warningText: "#F0932B",
    successText: "#2ECC71",
    secondaryText: "#D4A017",
    infoText: "#4A9EFF",

    border: "#253547",
    input: "#253547",

    fatal: "#F07575",
    fatalLight: "#2A0E0E",
    serious: "#F0932B",
    seriousLight: "#2A1A08",
    minor: "#2ECC71",
    minorLight: "#0E2318",
    property: "#8A9BB0",
    propertyLight: "#1E2D3E",
  },

  radius: 10,
};

export default colors;
