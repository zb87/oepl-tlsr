import type { LayoutCanvasSpec, LayoutDisplayOverride, LayoutNode, LayoutStyle } from '../shared/types.js';

export interface DefaultLayoutPreset {
  id: string;
  name: string;
  canvas: LayoutCanvasSpec;
  style: LayoutStyle;
  displayOverride: LayoutDisplayOverride;
  tree: LayoutNode;
}

export const DEFAULT_LAYOUT_PRESETS: DefaultLayoutPreset[] = [
  {
    "id": "default-weather-420",
    "name": "4.2\"天气",
    "canvas": {
      "presetId": "420",
      "width": 400,
      "height": 300,
      "colorMode": "bwr"
    },
    "style": {
      "dividerStyle": "solid"
    },
    "displayOverride": {
      "colorMode": "inherit",
      "lut": 1
    },
    "tree": {
      "id": "root-split",
      "kind": "split",
      "direction": "column",
      "ratio": 0.1,
      "gap": 0,
      "dividerStyle": "none",
      "dividerThickness": 1,
      "dividerColor": "black",
      "first": {
        "id": "top-bar-split",
        "kind": "split",
        "direction": "row",
        "ratio": 0.76,
        "gap": 0,
        "dividerStyle": "none",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "tile-date",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "date",
          "config": {
            "format": "long",
            "locale": "zh-CN",
            "fontSize": "12",
            "bold": true,
            "align": "left",
            "valign": "middle",
            "color": "auto",
            "dateFont": {
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            }
          },
          "style": {
            "padding": {
              "top": 2,
              "right": 4,
              "bottom": 2,
              "left": 6
            },
            "background": "black"
          }
        },
        "second": {
          "id": "tile-refresh",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "refresh-time",
          "config": {
            "prefix": "更新于",
            "format": "HH:mm",
            "locale": "zh-CN",
            "fontSize": "12",
            "bold": false,
            "align": "right",
            "valign": "middle",
            "color": "auto",
            "timeFont": {
              "size": 12,
              "color": "auto",
              "bold": false,
              "align": "right",
              "widthMode": "auto"
            }
          },
          "style": {
            "padding": {
              "top": 2,
              "right": 6,
              "bottom": 2,
              "left": 4
            },
            "background": "black"
          }
        }
      },
      "second": {
        "id": "split-3f22805d",
        "kind": "split",
        "direction": "column",
        "ratio": 0.46,
        "gap": 0,
        "dividerStyle": "inherit",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "split-ab369092",
          "kind": "split",
          "direction": "row",
          "ratio": 0.59,
          "gap": 4,
          "dividerStyle": "inherit",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "split-bca124e7",
            "kind": "split",
            "direction": "column",
            "ratio": 0.53,
            "gap": 0,
            "dividerStyle": "none",
            "dividerThickness": 1,
            "dividerColor": "black",
            "first": {
              "id": "tile-today",
              "kind": "tile",
              "pluginId": "swiss-weather",
              "tileType": "current-today",
              "config": {
                "locale": "zh-CN",
                "showCurrentTemp": false,
                "showMinMax": false,
                "showPrecipitation": true,
                "showWarning": true,
                "warningFont": {
                  "size": 16,
                  "color": "white",
                  "bold": true,
                  "align": "center",
                  "widthMode": "auto"
                },
                "iconSize": 64,
                "minMaxFont": {
                  "size": 28,
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "locationLabel": "",
                "rainFont": {
                  "size": 22,
                  "color": "red",
                  "bold": true,
                  "align": "right",
                  "verticalAlign": "center",
                  "lineHeight": "auto",
                  "widthMode": "auto",
                  "overflow": "squeeze"
                },
                "locationFont": {
                  "size": 16,
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "iconAlign": "center"
              },
              "style": {
                "padding": {
                  "top": 0,
                  "right": 8,
                  "bottom": 0,
                  "left": 8
                },
                "background": "white"
              }
            },
            "second": {
              "id": "tile-982d23dc",
              "kind": "tile",
              "pluginId": "swiss-weather",
              "tileType": "current-today",
              "config": {
                "postalCode": "",
                "locationLabel": "",
                "locale": "zh-CN",
                "showIcon": false,
                "iconSize": "auto",
                "iconAlign": "left",
                "locationFont": {
                  "size": "auto",
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "currentTempFont": {
                  "size": "auto",
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "minMaxFont": {
                  "size": 48,
                  "color": "auto",
                  "bold": true,
                  "align": "center",
                  "verticalAlign": "center",
                  "lineHeight": "auto",
                  "widthMode": "auto",
                  "overflow": "squeeze"
                },
                "rainFont": {
                  "size": "auto",
                  "color": "red",
                  "bold": true,
                  "align": "right",
                  "widthMode": "auto"
                },
                "warningFont": {
                  "size": "auto",
                  "color": "red",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "showCurrentTemp": false,
                "showMinMax": true,
                "showPrecipitation": false,
                "showWarning": false
              },
              "style": {
                "padding": {
                  "top": 0,
                  "right": 0,
                  "bottom": 0,
                  "left": 0
                },
                "background": "white"
              }
            }
          },
          "second": {
            "id": "tile-37de14b9",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "upcoming-vertical",
            "config": {
              "postalCode": "",
              "days": 4,
              "includeToday": false,
              "locale": "zh-CN",
              "iconSize": 24,
              "dayFont": {
                "size": 16,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "rainFont": {
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "tempFont": {
                "size": 16,
                "color": "auto",
                "bold": true,
                "align": "right",
                "verticalAlign": "center",
                "lineHeight": "auto",
                "widthMode": "auto",
                "overflow": "squeeze"
              },
              "showPrecipitation": false,
              "showIcon": true,
              "showRowDividers": true
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 0,
                "bottom": 0,
                "left": 0
              },
              "background": "white"
            }
          }
        },
        "second": {
          "id": "tile-6239b52c",
          "kind": "tile",
          "pluginId": "swiss-weather",
          "tileType": "chart-24h",
          "config": {
            "postalCode": "",
            "showIconsRow": true,
            "showPrecipBars": true,
            "showRightPrecipAxis": true,
            "showTimeAxis": true,
            "iconSize": 16,
            "tempAxisFont": {
              "size": 10,
              "color": "red",
              "bold": false,
              "align": "right",
              "widthMode": "auto"
            },
            "rainAxisFont": {
              "size": 10,
              "color": "auto",
              "bold": false,
              "align": "left",
              "widthMode": "auto"
            },
            "timeAxisFont": {
              "size": 10,
              "color": "auto",
              "bold": false,
              "align": "center",
              "widthMode": "auto"
            }
          },
          "style": {
            "padding": {
              "top": 2,
              "right": 0,
              "bottom": 0,
              "left": 0
            },
            "background": "white"
          }
        }
      }
    }
  },
  {
    "id": "default-weather-train-420",
    "name": "4.2\"天气+火车",
    "canvas": {
      "presetId": "420",
      "width": 400,
      "height": 300,
      "colorMode": "bwr"
    },
    "style": {
      "dividerStyle": "solid"
    },
    "displayOverride": {
      "colorMode": "inherit",
      "lut": 1
    },
    "tree": {
      "id": "root-split",
      "kind": "split",
      "direction": "column",
      "ratio": 0.1,
      "gap": 0,
      "dividerStyle": "none",
      "dividerThickness": 1,
      "dividerColor": "black",
      "first": {
        "id": "top-bar-split",
        "kind": "split",
        "direction": "row",
        "ratio": 0.76,
        "gap": 0,
        "dividerStyle": "none",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "tile-date",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "date",
          "config": {
            "format": "long",
            "locale": "zh-CN",
            "fontSize": "12",
            "bold": true,
            "align": "left",
            "valign": "middle",
            "color": "auto",
            "dateFont": {
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            }
          },
          "style": {
            "padding": {
              "top": 2,
              "right": 4,
              "bottom": 2,
              "left": 6
            },
            "background": "black"
          }
        },
        "second": {
          "id": "tile-refresh",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "refresh-time",
          "config": {
            "prefix": "更新于",
            "format": "HH:mm",
            "locale": "zh-CN",
            "fontSize": "12",
            "bold": false,
            "align": "right",
            "valign": "middle",
            "color": "auto",
            "timeFont": {
              "size": 12,
              "color": "auto",
              "bold": false,
              "align": "right",
              "widthMode": "auto"
            }
          },
          "style": {
            "padding": {
              "top": 2,
              "right": 6,
              "bottom": 2,
              "left": 4
            },
            "background": "black"
          }
        }
      },
      "second": {
        "id": "split-3f22805d",
        "kind": "split",
        "direction": "column",
        "ratio": 0.46,
        "gap": 0,
        "dividerStyle": "inherit",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "split-ab369092",
          "kind": "split",
          "direction": "row",
          "ratio": 0.59,
          "gap": 4,
          "dividerStyle": "inherit",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "split-dfbc2d66",
            "kind": "split",
            "direction": "column",
            "ratio": 0.53,
            "gap": 0,
            "dividerStyle": "none",
            "dividerThickness": 1,
            "dividerColor": "black",
            "first": {
              "id": "tile-today",
              "kind": "tile",
              "pluginId": "swiss-weather",
              "tileType": "current-today",
              "config": {
                "locale": "zh-CN",
                "showCurrentTemp": false,
                "showMinMax": false,
                "showPrecipitation": true,
                "showWarning": true,
                "warningFont": {
                  "size": 16,
                  "color": "white",
                  "bold": true,
                  "align": "center",
                  "widthMode": "auto"
                },
                "iconSize": 64,
                "minMaxFont": {
                  "size": 28,
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "locationLabel": "",
                "rainFont": {
                  "size": 22,
                  "color": "red",
                  "bold": true,
                  "align": "right",
                  "verticalAlign": "center",
                  "lineHeight": "auto",
                  "widthMode": "auto",
                  "overflow": "squeeze"
                },
                "locationFont": {
                  "size": 16,
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "iconAlign": "center"
              },
              "style": {
                "padding": {
                  "top": 0,
                  "right": 8,
                  "bottom": 0,
                  "left": 8
                },
                "background": "white"
              }
            },
            "second": {
              "id": "tile-0b679c5f",
              "kind": "tile",
              "pluginId": "swiss-weather",
              "tileType": "current-today",
              "config": {
                "postalCode": "",
                "locationLabel": "",
                "locale": "zh-CN",
                "showIcon": false,
                "iconSize": "auto",
                "iconAlign": "left",
                "locationFont": {
                  "size": "auto",
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "currentTempFont": {
                  "size": "auto",
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "minMaxFont": {
                  "size": 48,
                  "color": "auto",
                  "bold": true,
                  "align": "center",
                  "verticalAlign": "center",
                  "lineHeight": "auto",
                  "widthMode": "auto",
                  "overflow": "squeeze"
                },
                "rainFont": {
                  "size": "auto",
                  "color": "red",
                  "bold": true,
                  "align": "right",
                  "widthMode": "auto"
                },
                "warningFont": {
                  "size": "auto",
                  "color": "red",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "showCurrentTemp": false,
                "showMinMax": true,
                "showPrecipitation": false,
                "showWarning": false
              },
              "style": {
                "padding": {
                  "top": 0,
                  "right": 0,
                  "bottom": 0,
                  "left": 0
                },
                "background": "white"
              }
            }
          },
          "second": {
            "id": "tile-37de14b9",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "upcoming-vertical",
            "config": {
              "postalCode": "",
              "days": 4,
              "includeToday": false,
              "locale": "zh-CN",
              "iconSize": 24,
              "dayFont": {
                "size": 16,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "rainFont": {
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "tempFont": {
                "size": 16,
                "color": "auto",
                "bold": true,
                "align": "right",
                "verticalAlign": "center",
                "lineHeight": "auto",
                "widthMode": "auto",
                "overflow": "squeeze"
              },
              "showPrecipitation": false,
              "showIcon": true,
              "showRowDividers": true
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 0,
                "bottom": 0,
                "left": 0
              },
              "background": "white"
            }
          }
        },
        "second": {
          "id": "tile-6239b52c",
          "kind": "tile",
          "pluginId": "swiss-stationboard",
          "tileType": "departures-list",
          "config": {
            "stationId": "",
            "priorityRules": "",
            "timeWindowMinutes": 90,
            "filterMode": "all",
            "maxRows": 6,
            "headerFont": {
              "size": "auto",
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "lineFont": {
              "size": 14,
              "color": "auto",
              "bold": true,
              "align": "center",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "fixed",
              "overflow": "squeeze",
              "fixedWidth": 40
            },
            "timeFont": {
              "size": 14,
              "color": "auto",
              "bold": true,
              "align": "center",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "fixed",
              "overflow": "squeeze",
              "fixedWidth": 52
            },
            "delayFont": {
              "size": 16,
              "color": "red",
              "bold": true,
              "align": "center",
              "widthMode": "auto"
            },
            "destinationFont": {
              "size": 14,
              "color": "auto",
              "bold": true,
              "align": "left",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "auto",
              "overflow": "truncate"
            },
            "platformFont": {
              "size": 14,
              "color": "auto",
              "bold": false,
              "align": "center",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "fixed",
              "overflow": "truncate",
              "fixedWidth": 20
            },
            "showHeader": false,
            "showPlatform": true,
            "delayRowRedMinutes": 3,
            "locale": "en"
          },
          "style": {
            "padding": {
              "top": 2,
              "right": 4,
              "bottom": 2,
              "left": 4
            },
            "background": "white"
          }
        }
      }
    }
  },
  {
    "id": "default-weather-266",
    "name": "2.66\"天气",
    "canvas": {
      "presetId": "266",
      "width": 296,
      "height": 152,
      "colorMode": "bwr"
    },
    "style": {
      "dividerStyle": "solid"
    },
    "displayOverride": {
      "colorMode": "inherit",
      "lut": 1
    },
    "tree": {
      "id": "split-1a72b370",
      "kind": "split",
      "direction": "column",
      "ratio": 0.16,
      "gap": 0,
      "dividerStyle": "none",
      "dividerThickness": 1,
      "dividerColor": "black",
      "first": {
        "id": "split-e065a6bf",
        "kind": "split",
        "direction": "row",
        "ratio": 0.69,
        "gap": 0,
        "dividerStyle": "none",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "tile-3328d24c",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "date",
          "config": {
            "format": "long",
            "locale": "zh-CN",
            "dateFont": {
              "size": "auto",
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "valign": "middle"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 0,
              "bottom": 0,
              "left": 4
            },
            "background": "black"
          }
        },
        "second": {
          "id": "tile-aa8e8647",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "refresh-time",
          "config": {
            "prefix": "更新于",
            "format": "HH:mm",
            "locale": "zh-CN",
            "timeFont": {
              "size": 12,
              "color": "auto",
              "bold": false,
              "align": "right",
              "widthMode": "auto"
            },
            "valign": "middle"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 4,
              "bottom": 0,
              "left": 0
            },
            "background": "black"
          }
        }
      },
      "second": {
        "id": "split-f67b27f9",
        "kind": "split",
        "direction": "row",
        "ratio": 0.47,
        "gap": 4,
        "dividerStyle": "inherit",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "split-eeee1562",
          "kind": "split",
          "direction": "column",
          "ratio": 0.57,
          "gap": 0,
          "dividerStyle": "none",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "tile-011b3b9b",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "current-today",
            "config": {
              "locale": "zh-CN",
              "showCurrentTemp": false,
              "showMinMax": false,
              "showPrecipitation": true,
              "showWarning": true,
              "warningFont": {
                "size": 12,
                "color": "white",
                "bold": true,
                "align": "center",
                "widthMode": "auto"
              },
              "iconSize": 64,
              "minMaxFont": {
                "size": 12,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "locationLabel": "",
              "rainFont": {
                "size": 12,
                "color": "red",
                "bold": true,
                "align": "right",
                "verticalAlign": "center",
                "lineHeight": "auto",
                "widthMode": "auto",
                "overflow": "squeeze"
              },
              "locationFont": {
                "size": 16,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "iconAlign": "center",
              "showIcon": true
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 2,
                "bottom": 0,
                "left": 2
              },
              "background": "white"
            }
          },
          "second": {
            "id": "tile-a6777f27",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "current-today",
            "config": {
              "postalCode": "",
              "locationLabel": "",
              "locale": "zh-CN",
              "layoutMode": "auto",
              "showIcon": false,
              "iconSize": "auto",
              "iconAlign": "left",
              "locationFont": {
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "currentTempFont": {
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "minMaxFont": {
                "size": 28,
                "color": "auto",
                "bold": true,
                "align": "center",
                "verticalAlign": "center",
                "lineHeight": "auto",
                "widthMode": "auto",
                "overflow": "squeeze"
              },
              "rainFont": {
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "warningFont": {
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "showCurrentTemp": false,
              "showMinMax": true,
              "showPrecipitation": false,
              "showWarning": false
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 0,
                "bottom": 20,
                "left": 0
              },
              "background": "white"
            }
          }
        },
        "second": {
          "id": "tile-1bcb8697",
          "kind": "tile",
          "pluginId": "swiss-weather",
          "tileType": "upcoming-vertical",
          "config": {
            "postalCode": "",
            "days": 4,
            "includeToday": false,
            "locale": "zh-CN",
            "iconSize": "auto",
            "dayFont": {
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "rainFont": {
              "size": "auto",
              "color": "red",
              "bold": true,
              "align": "right",
              "widthMode": "auto"
            },
            "tempFont": {
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "right",
              "widthMode": "auto"
            },
            "showPrecipitation": false,
            "showIcon": true,
            "showRowDividers": true
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 0,
              "bottom": 0,
              "left": 0
            },
            "background": "white"
          }
        }
      }
    }
  },
  {
    "id": "default-weather-train-266",
    "name": "2.66\"天气+火车",
    "canvas": {
      "presetId": "266",
      "width": 296,
      "height": 152,
      "colorMode": "bwr"
    },
    "style": {
      "dividerStyle": "solid"
    },
    "displayOverride": {
      "colorMode": "inherit",
      "lut": 1
    },
    "tree": {
      "id": "split-1a72b370",
      "kind": "split",
      "direction": "column",
      "ratio": 0.16,
      "gap": 0,
      "dividerStyle": "none",
      "dividerThickness": 1,
      "dividerColor": "black",
      "first": {
        "id": "split-e065a6bf",
        "kind": "split",
        "direction": "row",
        "ratio": 0.69,
        "gap": 0,
        "dividerStyle": "none",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "tile-3328d24c",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "date",
          "config": {
            "format": "long",
            "locale": "zh-CN",
            "dateFont": {
              "size": "auto",
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "valign": "middle"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 0,
              "bottom": 0,
              "left": 4
            },
            "background": "black"
          }
        },
        "second": {
          "id": "tile-aa8e8647",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "refresh-time",
          "config": {
            "prefix": "更新于",
            "format": "HH:mm",
            "locale": "zh-CN",
            "timeFont": {
              "size": 12,
              "color": "auto",
              "bold": false,
              "align": "right",
              "widthMode": "auto"
            },
            "valign": "middle"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 4,
              "bottom": 0,
              "left": 0
            },
            "background": "black"
          }
        }
      },
      "second": {
        "id": "split-f67b27f9",
        "kind": "split",
        "direction": "row",
        "ratio": 0.47,
        "gap": 4,
        "dividerStyle": "inherit",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "split-3c7a06ef",
          "kind": "split",
          "direction": "column",
          "ratio": 0.57,
          "gap": 0,
          "dividerStyle": "none",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "tile-011b3b9b",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "current-today",
            "config": {
              "locale": "zh-CN",
              "showCurrentTemp": false,
              "showMinMax": false,
              "showPrecipitation": true,
              "showWarning": true,
              "warningFont": {
                "size": 12,
                "color": "white",
                "bold": true,
                "align": "center",
                "widthMode": "auto"
              },
              "iconSize": 64,
              "minMaxFont": {
                "size": 12,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "locationLabel": "",
              "rainFont": {
                "size": 12,
                "color": "red",
                "bold": true,
                "align": "right",
                "verticalAlign": "center",
                "lineHeight": "auto",
                "widthMode": "auto",
                "overflow": "squeeze"
              },
              "locationFont": {
                "size": 16,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "iconAlign": "center",
              "showIcon": true
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 2,
                "bottom": 0,
                "left": 2
              },
              "background": "white"
            }
          },
          "second": {
            "id": "tile-82942bb0",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "current-today",
            "config": {
              "postalCode": "",
              "locationLabel": "",
              "locale": "zh-CN",
              "layoutMode": "auto",
              "showIcon": false,
              "iconSize": "auto",
              "iconAlign": "left",
              "locationFont": {
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "currentTempFont": {
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "minMaxFont": {
                "size": 28,
                "color": "auto",
                "bold": true,
                "align": "center",
                "verticalAlign": "center",
                "lineHeight": "auto",
                "widthMode": "auto",
                "overflow": "squeeze"
              },
              "rainFont": {
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "warningFont": {
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "showCurrentTemp": false,
              "showMinMax": true,
              "showPrecipitation": false,
              "showWarning": false
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 0,
                "bottom": 20,
                "left": 0
              },
              "background": "white"
            }
          }
        },
        "second": {
          "id": "tile-1bcb8697",
          "kind": "tile",
          "pluginId": "swiss-stationboard",
          "tileType": "departures-list",
          "config": {
            "stationId": "",
            "priorityRules": "",
            "timeWindowMinutes": 90,
            "filterMode": "all",
            "maxRows": 5,
            "headerFont": {
              "size": "auto",
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "lineFont": {
              "size": 13,
              "color": "auto",
              "bold": true,
              "align": "center",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "fixed",
              "fixedWidth": 40
            },
            "timeFont": {
              "size": 13,
              "color": "auto",
              "bold": true,
              "align": "center",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "fixed",
              "fixedWidth": 44
            },
            "delayFont": {
              "size": 12,
              "color": "red",
              "bold": true,
              "align": "center",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "auto"
            },
            "destinationFont": {
              "size": 11,
              "color": "auto",
              "bold": false,
              "align": "left",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "auto"
            },
            "platformFont": {
              "size": "auto",
              "color": "auto",
              "bold": true,
              "align": "right",
              "widthMode": "auto"
            },
            "showHeader": false,
            "showPlatform": false,
            "delayRowRedMinutes": 3,
            "locale": "en"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 0,
              "bottom": 0,
              "left": 0
            },
            "background": "white"
          }
        }
      }
    }
  },
  {
    "id": "default-weather-750",
    "name": "7.5\"天气",
    "canvas": {
      "presetId": "750",
      "width": 800,
      "height": 480,
      "colorMode": "bwr"
    },
    "style": {
      "dividerStyle": "solid"
    },
    "displayOverride": {
      "colorMode": "inherit",
      "lut": 1
    },
    "tree": {
      "id": "split-3511aaaf",
      "kind": "split",
      "direction": "column",
      "ratio": 0.1,
      "gap": 4,
      "dividerStyle": "none",
      "dividerThickness": 1,
      "dividerColor": "black",
      "first": {
        "id": "split-3264ffe9",
        "kind": "split",
        "direction": "row",
        "ratio": 0.4625,
        "gap": 0,
        "dividerStyle": "none",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "tile-b736e197",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "date",
          "config": {
            "format": "long",
            "locale": "zh-CN",
            "dateFont": {
              "size": 28,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "valign": "middle"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 0,
              "bottom": 0,
              "left": 12
            },
            "background": "black"
          }
        },
        "second": {
          "id": "split-2eb19f8f",
          "kind": "split",
          "direction": "row",
          "ratio": 0.59,
          "gap": 0,
          "dividerStyle": "none",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "tile-62aed0cf",
            "kind": "tile",
            "pluginId": "basic-widgets",
            "tileType": "custom-text",
            "config": {
              "text": "Zürich HB",
              "textFont": {
                "size": 28,
                "color": "auto",
                "bold": false,
                "align": "center",
                "widthMode": "auto"
              },
              "valign": "middle"
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 0,
                "bottom": 0,
                "left": 0
              },
              "background": "black"
            }
          },
          "second": {
            "id": "tile-6abf216d",
            "kind": "tile",
            "pluginId": "basic-widgets",
            "tileType": "refresh-time",
            "config": {
              "prefix": "更新于",
              "format": "HH:mm",
              "locale": "zh-CN",
              "timeFont": {
                "size": 16,
                "color": "auto",
                "bold": false,
                "align": "right",
                "widthMode": "auto"
              },
              "valign": "middle"
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 12,
                "bottom": 0,
                "left": 0
              },
              "background": "black"
            }
          }
        }
      },
      "second": {
        "id": "split-f8d04325",
        "kind": "split",
        "direction": "row",
        "ratio": 0.59,
        "gap": 4,
        "dividerStyle": "inherit",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "split-8b0bb4f6",
          "kind": "split",
          "direction": "column",
          "ratio": 0.3,
          "gap": 4,
          "dividerStyle": "inherit",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "tile-b2b3d206",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "current-today",
            "config": {
              "postalCode": "",
              "locationLabel": "",
              "locale": "zh-CN",
              "layoutMode": "auto",
              "showIcon": true,
              "iconSize": 112,
              "iconAlign": "left",
              "locationFont": {
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "currentTempFont": {
                "size": 64,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "minMaxFont": {
                "size": 64,
                "color": "auto",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "rainFont": {
                "size": 28,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "warningFont": {
                "size": 28,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "showCurrentTemp": false,
              "showMinMax": true,
              "showPrecipitation": true,
              "showWarning": true
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 12,
                "bottom": 0,
                "left": 12
              },
              "background": "white"
            }
          },
          "second": {
            "id": "tile-beadaa01",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "chart-24h",
            "config": {
              "postalCode": "",
              "showIconsRow": true,
              "showPrecipBars": true,
              "showRightPrecipAxis": true,
              "showTimeAxis": true,
              "iconSize": 32,
              "tempAxisFont": {
                "size": "auto",
                "color": "red",
                "bold": false,
                "align": "right",
                "widthMode": "auto"
              },
              "rainAxisFont": {
                "size": "auto",
                "color": "auto",
                "bold": false,
                "align": "left",
                "widthMode": "auto"
              },
              "timeAxisFont": {
                "size": "auto",
                "color": "auto",
                "bold": false,
                "align": "center",
                "widthMode": "auto"
              }
            },
            "style": {
              "padding": {
                "top": 8,
                "right": 4,
                "bottom": 12,
                "left": 4
              },
              "background": "white"
            }
          }
        },
        "second": {
          "id": "tile-0be68250",
          "kind": "tile",
          "pluginId": "swiss-weather",
          "tileType": "upcoming-vertical",
          "config": {
            "postalCode": "",
            "days": 5,
            "includeToday": false,
            "locale": "zh-CN",
            "iconSize": 56,
            "dayFont": {
              "size": 32,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "rainFont": {
              "size": 22,
              "color": "red",
              "bold": true,
              "align": "right",
              "widthMode": "auto"
            },
            "tempFont": {
              "size": 32,
              "color": "auto",
              "bold": true,
              "align": "right",
              "widthMode": "auto"
            },
            "showPrecipitation": true,
            "showIcon": true,
            "showRowDividers": true,
            "tempRainLayout": "stacked"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 8,
              "bottom": 0,
              "left": 8
            },
            "background": "white"
          }
        }
      }
    }
  },
  {
    "id": "default-weather-train-750",
    "name": "7.5\"天气+火车",
    "canvas": {
      "presetId": "750",
      "width": 800,
      "height": 480,
      "colorMode": "bwr"
    },
    "style": {
      "dividerStyle": "solid"
    },
    "displayOverride": {
      "colorMode": "inherit",
      "lut": 1
    },
    "tree": {
      "id": "split-3511aaaf",
      "kind": "split",
      "direction": "column",
      "ratio": 0.1,
      "gap": 4,
      "dividerStyle": "none",
      "dividerThickness": 1,
      "dividerColor": "black",
      "first": {
        "id": "split-3264ffe9",
        "kind": "split",
        "direction": "row",
        "ratio": 0.4625,
        "gap": 0,
        "dividerStyle": "none",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "tile-b736e197",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "date",
          "config": {
            "format": "long",
            "locale": "zh-CN",
            "dateFont": {
              "size": 28,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "valign": "middle"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 0,
              "bottom": 0,
              "left": 12
            },
            "background": "black"
          }
        },
        "second": {
          "id": "split-2eb19f8f",
          "kind": "split",
          "direction": "row",
          "ratio": 0.59,
          "gap": 0,
          "dividerStyle": "none",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "tile-62aed0cf",
            "kind": "tile",
            "pluginId": "basic-widgets",
            "tileType": "custom-text",
            "config": {
              "text": "Zürich HB",
              "textFont": {
                "size": 28,
                "color": "auto",
                "bold": false,
                "align": "center",
                "widthMode": "auto"
              },
              "valign": "middle"
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 0,
                "bottom": 0,
                "left": 0
              },
              "background": "black"
            }
          },
          "second": {
            "id": "tile-6abf216d",
            "kind": "tile",
            "pluginId": "basic-widgets",
            "tileType": "refresh-time",
            "config": {
              "prefix": "更新于",
              "format": "HH:mm",
              "locale": "zh-CN",
              "timeFont": {
                "size": 16,
                "color": "auto",
                "bold": false,
                "align": "right",
                "widthMode": "auto"
              },
              "valign": "middle"
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 12,
                "bottom": 0,
                "left": 0
              },
              "background": "black"
            }
          }
        }
      },
      "second": {
        "id": "split-f8d04325",
        "kind": "split",
        "direction": "row",
        "ratio": 0.59,
        "gap": 4,
        "dividerStyle": "inherit",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "split-8b0bb4f6",
          "kind": "split",
          "direction": "column",
          "ratio": 0.3,
          "gap": 4,
          "dividerStyle": "inherit",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "tile-b2b3d206",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "current-today",
            "config": {
              "postalCode": "",
              "locationLabel": "",
              "locale": "zh-CN",
              "layoutMode": "auto",
              "showIcon": true,
              "iconSize": 112,
              "iconAlign": "left",
              "locationFont": {
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "currentTempFont": {
                "size": 64,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "minMaxFont": {
                "size": 64,
                "color": "auto",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "rainFont": {
                "size": 28,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "warningFont": {
                "size": 28,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "showCurrentTemp": false,
              "showMinMax": true,
              "showPrecipitation": true,
              "showWarning": true
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 12,
                "bottom": 0,
                "left": 12
              },
              "background": "white"
            }
          },
          "second": {
            "id": "tile-beadaa01",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "chart-24h",
            "config": {
              "postalCode": "",
              "showIconsRow": true,
              "showPrecipBars": true,
              "showRightPrecipAxis": true,
              "showTimeAxis": true,
              "iconSize": 32,
              "tempAxisFont": {
                "size": "auto",
                "color": "red",
                "bold": false,
                "align": "right",
                "widthMode": "auto"
              },
              "rainAxisFont": {
                "size": "auto",
                "color": "auto",
                "bold": false,
                "align": "left",
                "widthMode": "auto"
              },
              "timeAxisFont": {
                "size": "auto",
                "color": "auto",
                "bold": false,
                "align": "center",
                "widthMode": "auto"
              }
            },
            "style": {
              "padding": {
                "top": 8,
                "right": 4,
                "bottom": 12,
                "left": 4
              },
              "background": "white"
            }
          }
        },
        "second": {
          "id": "tile-0be68250",
          "kind": "tile",
          "pluginId": "swiss-stationboard",
          "tileType": "departures-list",
          "config": {
            "stationId": "",
            "priorityRules": "",
            "timeWindowMinutes": 90,
            "filterMode": "all",
            "maxRows": 12,
            "headerFont": {
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "lineFont": {
              "size": 14,
              "color": "auto",
              "bold": true,
              "align": "center",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "fixed",
              "fixedWidth": 44
            },
            "timeFont": {
              "size": 14,
              "color": "auto",
              "bold": true,
              "align": "center",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "fixed",
              "fixedWidth": 52
            },
            "delayFont": {
              "size": 14,
              "color": "red",
              "bold": true,
              "align": "center",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "auto"
            },
            "destinationFont": {
              "size": 14,
              "color": "auto",
              "bold": true,
              "align": "left",
              "verticalAlign": "center",
              "lineHeight": "auto",
              "widthMode": "auto"
            },
            "platformFont": {
              "size": 12,
              "color": "auto",
              "bold": true,
              "align": "right",
              "widthMode": "auto"
            },
            "showHeader": false,
            "showPlatform": true,
            "delayRowRedMinutes": 3,
            "locale": "en"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 8,
              "bottom": 0,
              "left": 8
            },
            "background": "white"
          }
        }
      }
    }
  },
  {
    "id": "default-dashboard-750",
    "name": "7.5\"显示屏",
    "canvas": {
      "presetId": "750",
      "width": 800,
      "height": 480,
      "colorMode": "bwr"
    },
    "style": {
      "dividerStyle": "solid"
    },
    "displayOverride": {
      "colorMode": "inherit",
      "lut": 1
    },
    "tree": {
      "id": "split-3511aaaf",
      "kind": "split",
      "direction": "column",
      "ratio": 0.12,
      "gap": 4,
      "dividerStyle": "none",
      "dividerThickness": 1,
      "dividerColor": "black",
      "first": {
        "id": "split-3264ffe9",
        "kind": "split",
        "direction": "row",
        "ratio": 0.6,
        "gap": 0,
        "dividerStyle": "none",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "tile-b736e197",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "date",
          "config": {
            "format": "long",
            "locale": "zh-CN",
            "dateFont": {
              "size": 36,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "valign": "middle"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 0,
              "bottom": 0,
              "left": 12
            },
            "background": "black"
          }
        },
        "second": {
          "id": "tile-6abf216d",
          "kind": "tile",
          "pluginId": "basic-widgets",
          "tileType": "refresh-time",
          "config": {
            "prefix": "更新于",
            "format": "HH:mm",
            "locale": "zh-CN",
            "timeFont": {
              "size": 16,
              "color": "auto",
              "bold": false,
              "align": "right",
              "widthMode": "auto"
            },
            "valign": "middle"
          },
          "style": {
            "padding": {
              "top": 0,
              "right": 12,
              "bottom": 0,
              "left": 0
            },
            "background": "black"
          }
        }
      },
      "second": {
        "id": "split-8b0bb4f6",
        "kind": "split",
        "direction": "column",
        "ratio": 0.33,
        "gap": 0,
        "dividerStyle": "inherit",
        "dividerThickness": 1,
        "dividerColor": "black",
        "first": {
          "id": "split-bc56c757",
          "kind": "split",
          "direction": "row",
          "ratio": 0.5,
          "gap": 4,
          "dividerStyle": "inherit",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "tile-b2b3d206",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "current-today",
            "config": {
              "postalCode": "",
              "locationLabel": "",
              "locale": "zh-CN",
              "layoutMode": "auto",
              "showIcon": true,
              "iconSize": 112,
              "iconAlign": "left",
              "locationFont": {
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "currentTempFont": {
                "size": 64,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "minMaxFont": {
                "size": 56,
                "color": "auto",
                "bold": true,
                "align": "right",
                "verticalAlign": "center",
                "lineHeight": "auto",
                "widthMode": "auto",
                "overflow": "squeeze"
              },
              "rainFont": {
                "size": 28,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "warningFont": {
                "size": 28,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "showCurrentTemp": false,
              "showMinMax": true,
              "showPrecipitation": true,
              "showWarning": true
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 12,
                "bottom": 0,
                "left": 12
              },
              "background": "white"
            }
          },
          "second": {
            "id": "tile-3398488e",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "upcoming-horizontal",
            "config": {
              "postalCode": "",
              "days": 5,
              "includeToday": false,
              "locale": "zh-CN",
              "iconSize": 48,
              "dayFont": {
                "size": 20,
                "color": "auto",
                "bold": true,
                "align": "center",
                "verticalAlign": "top",
                "lineHeight": 26,
                "widthMode": "auto",
                "overflow": "truncate"
              },
              "tempFont": {
                "size": 17,
                "color": "auto",
                "bold": true,
                "align": "center",
                "verticalAlign": "bottom",
                "lineHeight": 26,
                "widthMode": "auto",
                "overflow": "squeeze"
              },
              "rainFont": {
                "size": 13,
                "color": "red",
                "bold": true,
                "align": "center",
                "verticalAlign": "center",
                "lineHeight": 18,
                "widthMode": "auto",
                "overflow": "truncate"
              },
              "showPrecipitation": true,
              "showColumnDividers": true
            },
            "style": {
              "padding": {
                "top": 0,
                "right": 0,
                "bottom": 0,
                "left": 0
              },
              "background": "white"
            }
          }
        },
        "second": {
          "id": "split-7b096025",
          "kind": "split",
          "direction": "row",
          "ratio": 0.5,
          "gap": 4,
          "dividerStyle": "inherit",
          "dividerThickness": 1,
          "dividerColor": "black",
          "first": {
            "id": "tile-beadaa01",
            "kind": "tile",
            "pluginId": "swiss-weather",
            "tileType": "chart-24h",
            "config": {
              "postalCode": "",
              "showIconsRow": true,
              "showPrecipBars": true,
              "showRightPrecipAxis": true,
              "showTimeAxis": true,
              "iconSize": 32,
              "tempAxisFont": {
                "size": "auto",
                "color": "red",
                "bold": false,
                "align": "right",
                "widthMode": "auto"
              },
              "rainAxisFont": {
                "size": "auto",
                "color": "auto",
                "bold": false,
                "align": "left",
                "widthMode": "auto"
              },
              "timeAxisFont": {
                "size": "auto",
                "color": "auto",
                "bold": false,
                "align": "center",
                "widthMode": "auto"
              }
            },
            "style": {
              "padding": {
                "top": 8,
                "right": 4,
                "bottom": 12,
                "left": 4
              },
              "background": "white"
            }
          },
          "second": {
            "id": "split-6265bdac",
            "kind": "split",
            "direction": "row",
            "ratio": 0.6015,
            "gap": 4,
            "dividerStyle": "inherit",
            "dividerThickness": 1,
            "dividerColor": "black",
            "first": {
              "id": "tile-3cca081a",
              "kind": "tile",
              "pluginId": "tasks",
              "tileType": "task-list",
              "config": {
                "provider": "ha-todo",
                "haEntityId": "todo.home",
                "caldavUrl": "",
                "title": "待办事项",
                "groupBy": "due",
                "sortBy": "due",
                "maxItems": 12,
                "showCompleted": true,
                "showDueDate": true,
                "showPriority": true,
                "showHeader": true,
                "showCount": true,
                "livePush": true,
                "locale": "zh-CN",
                "headerFont": {
                  "size": 16,
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "sectionFont": {
                  "size": 16,
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "verticalAlign": "center",
                  "lineHeight": 26,
                  "widthMode": "auto"
                },
                "itemFont": {
                  "size": 16,
                  "color": "auto",
                  "bold": false,
                  "align": "left",
                  "verticalAlign": "center",
                  "lineHeight": "auto",
                  "widthMode": "auto",
                  "overflow": "truncate"
                },
                "metaFont": {
                  "size": 12,
                  "color": "auto",
                  "bold": false,
                  "align": "right",
                  "widthMode": "auto"
                }
              },
              "style": {
                "padding": {
                  "top": 8,
                  "right": 4,
                  "bottom": 0,
                  "left": 4
                },
                "background": "white"
              }
            },
            "second": {
              "id": "split-b468e50e",
              "kind": "split",
              "direction": "column",
              "ratio": 0.49,
              "gap": 4,
              "dividerStyle": "none",
              "dividerThickness": 1,
              "dividerColor": "black",
              "first": {
                "id": "tile-6618b376",
                "kind": "tile",
                "pluginId": "home-assistant",
                "tileType": "sensor-list",
                "config": {
                  "title": "室内",
                  "rows": [
                    {
                      "entityId": "sensor.living_room_temperature",
                      "label": "温度",
                      "decimals": "1",
                      "highThreshold": "26",
                      "lowThreshold": "23",
                      "livePushThreshold": "0.5"
                    },
                    {
                      "entityId": "sensor.living_room_humidity",
                      "label": "湿度",
                      "decimals": "0",
                      "lowThreshold": "30",
                      "highThreshold": "60",
                      "livePushThreshold": "5"
                    },
                    {
                      "entityId": "sensor.office_co2",
                      "label": "二氧化碳",
                      "decimals": "0",
                      "highThreshold": "1000",
                      "livePushThreshold": "100"
                    },
                    {
                      "entityId": "sensor.solar_power",
                      "label": "新风机",
                      "unit": "",
                      "decimals": "auto",
                      "highThreshold": "26",
                      "lowThreshold": "23",
                      "livePushThreshold": "1"
                    }
                  ],
                  "showDividers": true,
                  "livePush": true,
                  "livePushThreshold": "",
                  "headerFont": {
                    "size": 16,
                    "color": "auto",
                    "bold": true,
                    "align": "left",
                    "widthMode": "auto"
                  },
                  "labelFont": {
                    "size": 14,
                    "color": "auto",
                    "bold": false,
                    "align": "left",
                    "verticalAlign": "center",
                    "lineHeight": "auto",
                    "widthMode": "auto"
                  },
                  "valueFont": {
                    "size": 16,
                    "color": "auto",
                    "bold": true,
                    "align": "left",
                    "verticalAlign": "center",
                    "lineHeight": "auto",
                    "widthMode": "auto",
                    "overflow": "squeeze"
                  }
                },
                "style": {
                  "padding": {
                    "top": 8,
                    "right": 0,
                    "bottom": 0,
                    "left": 0
                  },
                  "background": "white"
                }
              },
              "second": {
                "id": "tile-6bb0b794",
                "kind": "tile",
                "pluginId": "home-assistant",
                "tileType": "sensor-list",
                "config": {
                  "title": "室外",
                  "rows": [
                    {
                      "entityId": "sensor.living_room_temperature",
                      "label": "阳台温度",
                      "decimals": "1",
                      "livePushThreshold": "1",
                      "lowThreshold": "5",
                      "highThreshold": "28"
                    },
                    {
                      "entityId": "sensor.living_room_humidity",
                      "label": "阳台湿度",
                      "decimals": "0"
                    },
                    {
                      "entityId": "sensor.battery_soc",
                      "label": "气象站",
                      "unit": "",
                      "decimals": "1",
                      "highThreshold": "28",
                      "lowThreshold": "5",
                      "livePushThreshold": "1"
                    },
                    {
                      "entityId": "sensor.solar_power",
                      "label": "新风机",
                      "unit": "",
                      "decimals": "auto",
                      "highThreshold": "28",
                      "lowThreshold": "5",
                      "livePushThreshold": "1"
                    }
                  ],
                  "showDividers": true,
                  "livePush": false,
                  "livePushThreshold": "",
                  "headerFont": {
                    "size": 16,
                    "color": "auto",
                    "bold": true,
                    "align": "left",
                    "widthMode": "auto"
                  },
                  "labelFont": {
                    "size": 14,
                    "color": "auto",
                    "bold": false,
                    "align": "left",
                    "verticalAlign": "center",
                    "lineHeight": "auto",
                    "widthMode": "auto"
                  },
                  "valueFont": {
                    "size": 16,
                    "color": "auto",
                    "bold": true,
                    "align": "left",
                    "verticalAlign": "center",
                    "lineHeight": "auto",
                    "widthMode": "auto",
                    "overflow": "squeeze"
                  }
                },
                "style": {
                  "padding": {
                    "top": 4,
                    "right": 0,
                    "bottom": 0,
                    "left": 0
                  },
                  "background": "white"
                }
              }
            }
          }
        }
      }
    }
  }
];
