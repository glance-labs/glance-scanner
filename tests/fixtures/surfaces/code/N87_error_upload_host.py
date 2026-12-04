def check_host(addr):
    if addr.is_private:
        raise ContractError("upload host resolved to a non-public address")
    return addr
