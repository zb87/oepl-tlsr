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
              "family": "unifont",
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
              "family": "pixel-12",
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
                  "family": "unifont",
                  "size": 16,
                  "color": "red",
                  "bold": true,
                  "align": "center",
                  "widthMode": "auto"
                },
                "iconSize": 64,
                "minMaxFont": {
                  "family": "dejavu-sans",
                  "size": 28,
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "locationLabel": "",
                "rainFont": {
                  "family": "auto",
                  "size": 22,
                  "color": "red",
                  "bold": true,
                  "align": "right",
                  "widthMode": "auto"
                },
                "locationFont": {
                  "family": "unifont",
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
                  "family": "pixel-12",
                  "size": "auto",
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "currentTempFont": {
                  "family": "dejavu-sans",
                  "size": "auto",
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "minMaxFont": {
                  "family": "dejavu-sans",
                  "size": 40,
                  "color": "auto",
                  "bold": true,
                  "align": "center",
                  "widthMode": "auto"
                },
                "rainFont": {
                  "family": "pixel-12",
                  "size": "auto",
                  "color": "red",
                  "bold": true,
                  "align": "right",
                  "widthMode": "auto"
                },
                "warningFont": {
                  "family": "pixel-12",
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
                "family": "unifont",
                "size": 16,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "rainFont": {
                "family": "pixel-12",
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "tempFont": {
                "family": "unifont",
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
              "family": "pixel-10",
              "size": 10,
              "color": "red",
              "bold": false,
              "align": "right",
              "widthMode": "auto"
            },
            "rainAxisFont": {
              "family": "pixel-10",
              "size": 10,
              "color": "auto",
              "bold": false,
              "align": "left",
              "widthMode": "auto"
            },
            "timeAxisFont": {
              "family": "pixel-10",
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
              "family": "unifont",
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
              "family": "pixel-12",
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
                  "family": "unifont",
                  "size": 16,
                  "color": "red",
                  "bold": true,
                  "align": "center",
                  "widthMode": "auto"
                },
                "iconSize": 64,
                "minMaxFont": {
                  "family": "dejavu-sans",
                  "size": 28,
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "locationLabel": "",
                "rainFont": {
                  "family": "auto",
                  "size": 22,
                  "color": "red",
                  "bold": true,
                  "align": "right",
                  "widthMode": "auto"
                },
                "locationFont": {
                  "family": "unifont",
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
                  "family": "pixel-12",
                  "size": "auto",
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "currentTempFont": {
                  "family": "dejavu-sans",
                  "size": "auto",
                  "color": "auto",
                  "bold": true,
                  "align": "left",
                  "widthMode": "auto"
                },
                "minMaxFont": {
                  "family": "dejavu-sans",
                  "size": 40,
                  "color": "auto",
                  "bold": true,
                  "align": "center",
                  "widthMode": "auto"
                },
                "rainFont": {
                  "family": "pixel-12",
                  "size": "auto",
                  "color": "red",
                  "bold": true,
                  "align": "right",
                  "widthMode": "auto"
                },
                "warningFont": {
                  "family": "pixel-12",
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
                "family": "unifont",
                "size": 16,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "rainFont": {
                "family": "pixel-12",
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "tempFont": {
                "family": "unifont",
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
              "family": "pixel-12",
              "size": "auto",
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "lineFont": {
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "center",
              "widthMode": "fixed",
              "fixedWidth": 40
            },
            "timeFont": {
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "center",
              "widthMode": "fixed",
              "fixedWidth": 52
            },
            "delayFont": {
              "family": "unifont",
              "size": 16,
              "color": "red",
              "bold": true,
              "align": "center",
              "widthMode": "auto"
            },
            "destinationFont": {
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "platformFont": {
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": false,
              "align": "center",
              "widthMode": "fixed",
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
              "family": "auto",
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
              "family": "pixel-12",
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
                "family": "pixel-12",
                "size": 12,
                "color": "red",
                "bold": true,
                "align": "center",
                "widthMode": "auto"
              },
              "iconSize": 64,
              "minMaxFont": {
                "family": "pixel-12",
                "size": 12,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "locationLabel": "",
              "rainFont": {
                "family": "pixel-12",
                "size": 12,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "locationFont": {
                "family": "unifont",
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
                "family": "pixel-12",
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "currentTempFont": {
                "family": "dejavu-sans",
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "minMaxFont": {
                "family": "dejavu-sans",
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "center",
                "widthMode": "auto"
              },
              "rainFont": {
                "family": "pixel-12",
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "warningFont": {
                "family": "pixel-12",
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
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "rainFont": {
              "family": "pixel-12",
              "size": "auto",
              "color": "red",
              "bold": true,
              "align": "right",
              "widthMode": "auto"
            },
            "tempFont": {
              "family": "unifont",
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
              "family": "auto",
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
              "family": "pixel-12",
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
                "family": "pixel-12",
                "size": 12,
                "color": "red",
                "bold": true,
                "align": "center",
                "widthMode": "auto"
              },
              "iconSize": 64,
              "minMaxFont": {
                "family": "pixel-12",
                "size": 12,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "locationLabel": "",
              "rainFont": {
                "family": "pixel-12",
                "size": 12,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "locationFont": {
                "family": "unifont",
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
                "family": "pixel-12",
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "currentTempFont": {
                "family": "dejavu-sans",
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "minMaxFont": {
                "family": "dejavu-sans",
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "center",
                "widthMode": "auto"
              },
              "rainFont": {
                "family": "pixel-12",
                "size": "auto",
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "warningFont": {
                "family": "pixel-12",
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
              "family": "pixel-12",
              "size": "auto",
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "lineFont": {
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "center",
              "widthMode": "fixed",
              "fixedWidth": 40
            },
            "timeFont": {
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "center",
              "widthMode": "fixed",
              "fixedWidth": 48
            },
            "delayFont": {
              "family": "pixel-10",
              "size": "auto",
              "color": "red",
              "bold": true,
              "align": "center",
              "widthMode": "auto"
            },
            "destinationFont": {
              "family": "pixel-12",
              "size": 12,
              "color": "auto",
              "bold": false,
              "align": "left",
              "widthMode": "auto"
            },
            "platformFont": {
              "family": "pixel-12",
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
        "ratio": 0.43,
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
              "family": "dejavu-sans",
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
                "family": "dejavu-sans",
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
                "family": "unifont",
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
                "family": "pixel-12",
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "currentTempFont": {
                "family": "dejavu-sans",
                "size": 64,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "minMaxFont": {
                "family": "dejavu-sans",
                "size": 64,
                "color": "auto",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "rainFont": {
                "family": "auto",
                "size": 28,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "warningFont": {
                "family": "auto",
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
                "family": "pixel-12",
                "size": "auto",
                "color": "red",
                "bold": false,
                "align": "right",
                "widthMode": "auto"
              },
              "rainAxisFont": {
                "family": "pixel-12",
                "size": "auto",
                "color": "auto",
                "bold": false,
                "align": "left",
                "widthMode": "auto"
              },
              "timeAxisFont": {
                "family": "pixel-12",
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
              "family": "auto",
              "size": 32,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "rainFont": {
              "family": "auto",
              "size": 22,
              "color": "red",
              "bold": true,
              "align": "right",
              "widthMode": "auto"
            },
            "tempFont": {
              "family": "auto",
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
        "ratio": 0.43,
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
              "family": "dejavu-sans",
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
                "family": "dejavu-sans",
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
                "family": "unifont",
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
                "family": "pixel-12",
                "size": "auto",
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "currentTempFont": {
                "family": "dejavu-sans",
                "size": 64,
                "color": "auto",
                "bold": true,
                "align": "left",
                "widthMode": "auto"
              },
              "minMaxFont": {
                "family": "dejavu-sans",
                "size": 64,
                "color": "auto",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "rainFont": {
                "family": "auto",
                "size": 28,
                "color": "red",
                "bold": true,
                "align": "right",
                "widthMode": "auto"
              },
              "warningFont": {
                "family": "auto",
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
                "family": "pixel-12",
                "size": "auto",
                "color": "red",
                "bold": false,
                "align": "right",
                "widthMode": "auto"
              },
              "rainAxisFont": {
                "family": "pixel-12",
                "size": "auto",
                "color": "auto",
                "bold": false,
                "align": "left",
                "widthMode": "auto"
              },
              "timeAxisFont": {
                "family": "pixel-12",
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
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "lineFont": {
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "center",
              "widthMode": "fixed",
              "fixedWidth": 44
            },
            "timeFont": {
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "center",
              "widthMode": "fixed",
              "fixedWidth": 52
            },
            "delayFont": {
              "family": "unifont",
              "size": 16,
              "color": "red",
              "bold": true,
              "align": "center",
              "widthMode": "auto"
            },
            "destinationFont": {
              "family": "unifont",
              "size": 16,
              "color": "auto",
              "bold": true,
              "align": "left",
              "widthMode": "auto"
            },
            "platformFont": {
              "family": "pixel-12",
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
  }
];
