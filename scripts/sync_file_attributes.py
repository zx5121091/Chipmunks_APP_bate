"""Small Windows file-attribute helpers shared by the sync assistant."""

import os


def hide_windows_file(path):
    """Set the Hidden attribute on an existing Windows file.

    This is a display preference only. Unsupported platforms, missing paths,
    directories, and attribute failures are intentionally non-fatal.
    """
    if os.name != 'nt':
        return False
    try:
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
        get_attributes = kernel32.GetFileAttributesW
        get_attributes.argtypes = [wintypes.LPCWSTR]
        get_attributes.restype = wintypes.DWORD
        set_attributes = kernel32.SetFileAttributesW
        set_attributes.argtypes = [wintypes.LPCWSTR, wintypes.DWORD]
        set_attributes.restype = wintypes.BOOL

        filename = os.fsdecode(os.fspath(path))
        attributes = get_attributes(filename)
        if attributes == 0xFFFFFFFF or attributes & 0x10:  # Invalid or a directory.
            return False
        if attributes & 0x02:
            return True
        # NORMAL is valid only by itself; preserve every other existing flag.
        return bool(set_attributes(filename, (attributes & ~0x80) | 0x02))
    except (OSError, ValueError):
        return False
