#include "libc_mini.h"

void *memcpy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    while (n--) {
        *d++ = *s++;
    }
    return dst;
}

void *memmove(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    if (d < s) {
        while (n--) {
            *d++ = *s++;
        }
    } else if (d > s) {
        d += n;
        s += n;
        while (n--) {
            *--d = *--s;
        }
    }
    return dst;
}

void *memset(void *dst, int c, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    while (n--) {
        *d++ = (uint8_t)c;
    }
    return dst;
}

int memcmp(const void *s1, const void *s2, size_t n) {
    const uint8_t *a = (const uint8_t *)s1;
    const uint8_t *b = (const uint8_t *)s2;
    while (n--) {
        if (*a != *b) {
            return (int)*a - (int)*b;
        }
        a++;
        b++;
    }
    return 0;
}

size_t strlen(const char *s) {
    size_t len = 0;
    if (!s) return 0;
    while (*s++) len++;
    return len;
}

int abs(int x) {
    return (x < 0) ? -x : x;
}

static void put_ch(char **out, size_t *rem, char c) {
    if (*rem > 1) {
        *(*out)++ = c;
        (*rem)--;
    }
}

static void fmt_uint(char **out, size_t *rem, unsigned long val, int base,
                     int width, char pad, int uppercase) {
    char tmp[32];
    int n = 0;
    const char *digits = uppercase ? "0123456789ABCDEF" : "0123456789abcdef";
    if (val == 0) {
        tmp[n++] = '0';
    } else {
        while (val > 0 && n < (int)sizeof(tmp)) {
            tmp[n++] = digits[val % (unsigned)base];
            val /= (unsigned)base;
        }
    }
    for (int i = n; i < width; i++) {
        put_ch(out, rem, pad);
    }
    while (n > 0) {
        put_ch(out, rem, tmp[--n]);
    }
}

int mini_vsnprintf(char *buf, size_t size, const char *fmt, va_list ap) {
    if (!buf || size == 0) return 0;
    char *out = buf;
    size_t rem = size;

    while (*fmt && rem > 1) {
        if (*fmt != '%') {
            put_ch(&out, &rem, *fmt++);
            continue;
        }
        fmt++;
        char pad = ' ';
        if (*fmt == '0') {
            pad = '0';
            fmt++;
        }
        int width = 0;
        while (*fmt >= '0' && *fmt <= '9') {
            width = width * 10 + (*fmt - '0');
            fmt++;
        }
        int is_long = 0;
        if (*fmt == 'l') {
            is_long = 1;
            fmt++;
        }
        char spec = *fmt ? *fmt++ : '\0';
        switch (spec) {
            case 's': {
                const char *s = va_arg(ap, const char *);
                if (!s) s = "(null)";
                while (*s && rem > 1) put_ch(&out, &rem, *s++);
                break;
            }
            case 'c': {
                char c = (char)va_arg(ap, int);
                put_ch(&out, &rem, c);
                break;
            }
            case 'd':
            case 'i': {
                long v = is_long ? va_arg(ap, long) : (long)va_arg(ap, int);
                if (v < 0) {
                    put_ch(&out, &rem, '-');
                    if (width > 0) width--;
                    fmt_uint(&out, &rem, (unsigned long)(-v), 10, width, pad, 0);
                } else {
                    fmt_uint(&out, &rem, (unsigned long)v, 10, width, pad, 0);
                }
                break;
            }
            case 'u': {
                unsigned long v = is_long ? va_arg(ap, unsigned long) : (unsigned long)va_arg(ap, unsigned int);
                fmt_uint(&out, &rem, v, 10, width, pad, 0);
                break;
            }
            case 'x':
            case 'X': {
                unsigned long v = is_long ? va_arg(ap, unsigned long) : (unsigned long)va_arg(ap, unsigned int);
                fmt_uint(&out, &rem, v, 16, width, pad, spec == 'X');
                break;
            }
            case '%':
                put_ch(&out, &rem, '%');
                break;
            default:
                if (spec) put_ch(&out, &rem, spec);
                break;
        }
    }
    *out = '\0';
    return (int)(out - buf);
}

int mini_snprintf(char *buf, size_t size, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    int n = mini_vsnprintf(buf, size, fmt, ap);
    va_end(ap);
    return n;
}
