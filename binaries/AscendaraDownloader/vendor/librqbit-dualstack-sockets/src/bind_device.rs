#[cfg(test)]
pub(crate) mod tests;

use crate::Error;
use std::{ffi::CString, net::Ipv4Addr, num::NonZeroU32, str::FromStr};

#[derive(Debug, Clone)]
pub struct BindDevice {
    #[allow(unused)]
    index: NonZeroU32,
    #[allow(unused)]
    name: CString,
    #[allow(unused)]
    local_ipv4: Option<Ipv4Addr>,
}

impl BindDevice {
    #[cfg(not(windows))]
    pub fn new_from_name(name: &str) -> crate::Result<Self> {
        let name = CString::new(name).map_err(|_| Error::BindDeviceInvalid)?;

        let index = unsafe { libc::if_nametoindex(name.as_ptr()) };
        let index = NonZeroU32::new(index)
            .ok_or_else(|| Error::BindDeviceInvalidError(std::io::Error::last_os_error()))?;
        Ok(Self {
            index,
            name,
            local_ipv4: None,
        })
    }

    /// Ascendara patch: Windows has no SO_BINDTODEVICE, so the adapter is
    /// looked up by its friendly name ("NordLynx", "Ethernet 2") and sockets
    /// are pinned to it with IP_UNICAST_IF / IPV6_UNICAST_IF.
    #[cfg(windows)]
    pub fn new_from_name(name: &str) -> crate::Result<Self> {
        use network_interface::{Addr, NetworkInterface, NetworkInterfaceConfig};

        let wanted = name.trim();
        let cname = CString::new(wanted).map_err(|_| Error::BindDeviceInvalid)?;
        let interfaces = NetworkInterface::show().map_err(|e| {
            Error::BindDeviceInvalidError(std::io::Error::other(e.to_string()))
        })?;
        let nic = interfaces
            .iter()
            .find(|nic| nic.name.eq_ignore_ascii_case(wanted))
            .ok_or_else(|| {
                Error::BindDeviceInvalidError(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    format!("network interface \"{wanted}\" was not found"),
                ))
            })?;
        let index = NonZeroU32::new(nic.index).ok_or(Error::BindDeviceInvalid)?;
        let local_ipv4 = nic.addr.iter().find_map(|addr| match addr {
            Addr::V4(v4) if !v4.ip.is_unspecified() => Some(v4.ip),
            _ => None,
        });
        Ok(Self {
            index,
            name: cname,
            local_ipv4,
        })
    }

    /// The interface's IPv4 address when it was looked up. Only filled in on
    /// Windows, where HTTP clients are bound by source address instead of by
    /// device name.
    pub fn local_ipv4(&self) -> Option<Ipv4Addr> {
        self.local_ipv4
    }

    pub fn index(&self) -> NonZeroU32 {
        self.index
    }

    pub fn name(&self) -> &str {
        // We constructed from a string so this can't fail
        unsafe { std::str::from_utf8_unchecked(self.name.to_bytes()) }
    }

    #[cfg(target_os = "macos")]
    pub fn bind_sref(&self, sref: &socket2::Socket, is_v6: bool) -> crate::Result<()> {
        if is_v6 {
            sref.bind_device_by_index_v6(Some(self.index))
                .map_err(Error::BindDeviceSetDeviceError)
        } else {
            sref.bind_device_by_index_v4(Some(self.index))
                .map_err(Error::BindDeviceSetDeviceError)
        }
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    pub fn bind_sref(&self, sref: &socket2::Socket, _is_v6: bool) -> crate::Result<()> {
        let name = self.name.as_bytes_with_nul();
        sref.bind_device(Some(name))
            .map_err(Error::BindDeviceSetDeviceError)
    }

    #[cfg(windows)]
    pub fn bind_sref(&self, sref: &socket2::Socket, is_v6: bool) -> crate::Result<()> {
        use std::os::windows::io::AsRawSocket;
        use windows_sys::Win32::Networking::WinSock::{
            IP_UNICAST_IF, IPPROTO_IP, IPPROTO_IPV6, IPV6_UNICAST_IF, SOCKET, setsockopt,
        };

        let socket = sref.as_raw_socket() as SOCKET;
        let set = |level: i32, option: i32, value: u32| -> crate::Result<()> {
            let rc = unsafe {
                setsockopt(
                    socket,
                    level,
                    option,
                    &value as *const u32 as *const u8,
                    std::mem::size_of::<u32>() as i32,
                )
            };
            if rc == 0 {
                Ok(())
            } else {
                Err(Error::BindDeviceSetDeviceError(
                    std::io::Error::last_os_error(),
                ))
            }
        };

        let index = self.index.get();
        if is_v6 {
            // IPv6 takes the index in host byte order.
            set(IPPROTO_IPV6, IPV6_UNICAST_IF, index)?;
        }
        // IPv4 takes the index in network byte order. Dual-stack IPv6 sockets
        // carry IPv4 traffic too, so they need this as well.
        set(IPPROTO_IP, IP_UNICAST_IF, index.to_be())
    }
}

impl FromStr for BindDevice {
    type Err = crate::Error;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::new_from_name(s)
    }
}
