"""A joint neural value approximation with a time head per five-minute slot."""
from __future__ import annotations

import torch
from torch import nn

from .core import T



class ValueNet(nn.Module):
    """Normalized differences versus the target SOC, not a direct dispatch policy.

    The analytical part values internal MWh at the daily mean price (linear detrending).
    Learned features include univariate hinges and a joint SiLU MLP. Each output is a
    separate time head. The active head alone is needed by the controller.
    """

    def __init__(self, c, width=128, depth=2):
        super().__init__()
        self.width = width
        self.depth = depth
        cells = c["batteries"]
        mean_price = c["cost"]["mean_price_cny_mwh"]
        self.scale = float(mean_price*.4)
        self.register_buffer("target",torch.tensor([x["target"] for x in cells],dtype=torch.float32))
        self.register_buffer("e",torch.tensor([x["e_mwh"] for x in cells],dtype=torch.float32))
        self.register_buffer("knots",torch.arange(5,100,5,dtype=torch.float32).view(1,1,-1))
        layers = []
        for layer in range(depth):
            layers.extend((nn.Linear(3 if not layer else width,width),nn.SiLU()))
        self.trunk = nn.Sequential(*layers)
        self.head = nn.Linear(width+3+3*self.knots.numel(),T,bias=False)
        nn.init.zeros_(self.head.weight)

    def features(self,q):
        x = (q-self.target)/40.
        hinges = torch.relu((q.unsqueeze(2)-self.knots)/40.).flatten(1)
        return torch.cat((x,hinges*.25,self.trunk(x)),dim=1)

    def forward(self,q):
        """[B,3] percent -> [B,288] normalized relative cost."""
        return self.head(self.features(q)-self.features(self.target[None])) - ((q-self.target)*self.e).sum(1,keepdim=True)/40.

def choose_device(name, refresh=False):
    if name == "auto":
        name = "cuda" if torch.cuda.is_available() else "cpu"
    if name.startswith("cuda") and not torch.cuda.is_available():
        raise RuntimeError("CUDA unavailable. Install a CUDA-enabled PyTorch build and check the NVIDIA driver. "
                           "Use --device cpu explicitly for a CPU test.")
    device = torch.device(name)
    if device.type not in ("cpu","cuda"):
        raise ValueError("Use cpu, cuda or cuda:N.")
    if device.type == "cuda":
        torch.cuda.set_device(device.index or 0)
        a = torch.ones((256,256),device=device)
        if (a@a).min().item() != 256:
            raise RuntimeError("CUDA matrix product failed.")
        free,_ = torch.cuda.mem_get_info()
        if refresh and free < 2*1024**3:
            raise RuntimeError("Bellman refresh needs 2 GiB free CUDA memory. Free VRAM or use CPU.")
    return device


def loss_terms(pred, y, mask):
    """Return errors in value and adjacent-SOC differences separately."""
    err = pred-y
    d = err[:,1]-err[:,0]
    ok = mask[:,1]*mask[:,0]
    return ((err.square()*mask).sum()/mask.sum().clamp_min(1.),
            (d.square()*ok).sum()/ok.sum().clamp_min(1.))
